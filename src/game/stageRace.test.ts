/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
  STAGE_RACE_PRESETS,
  getDefaultTourPresetForDivision,
  KOM_POINTS_BY_CATEGORY,
  SPRINT_BANNER_POINTS,
  SPRINT_BANNER_TIME_BONUSES,
  FINISH_SPRINT_POINTS,
  FINISH_TIME_BONUSES,
  normalizeRouteBanners,
  resolveRouteBanners,
  autoDetectRouteBanners,
  inferDefaultFinishPoints,
  resolveStageFinishPoints,
  applyUciThreeSecondRule,
  computeReplenishedGlycogen,
  evaluateBannerCrossings,
  createTourLockedRoster,
  instantiateStagePelotonFromRoster,
  tallyStageBannerAndFinishScores,
  finalizeStageForTour,
  computeLiveVirtualTourStats,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  getSortedTeamStandings,
  buildMidStageSnapshot,
  serializeMidStageRiders,
  restoreMidStageRiders,
  resolveActiveStageRaceJerseys,
  getStageRaceJerseyTooltip,
  saveStageRace,
  loadStageRace,
  clearStageRace,
  formatTourTime,
  formatTimeGap,
} from './stageRace.ts';
import { buildRouteFromSectors, CLASSIC_ROUTE } from './track.ts';
import { compactRouteForStorage, StorageLike } from './savedRoutes.ts';
import { BannerCrossingRecord, CourseBanner, RaceFinisher, StageRaceSaveData } from './types.ts';
import { STARTING_GELS } from './nutrition.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('STAGE_RACE_PRESETS auto-discovers shipped .stage-race.json files from src/courses with pre-baked stage routes', () => {
  assert.ok(STAGE_RACE_PRESETS.length >= 1, 'Should discover shipped stage races from src/courses');
  const tdffEntry = STAGE_RACE_PRESETS.find((p) => p.id === 'tour-de-france-femmes-2026');
  assert.ok(tdffEntry, 'Should discover tour-de-france-femmes-2026.stage-race.json');
  assert.equal(TOUR_DE_FRANCE_FEMMES_2026_PRESET.id, 'tour-de-france-femmes-2026');
  assert.equal(TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages.length, 9);

  for (let i = 0; i < 9; i++) {
    const st = TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages[i];
    assert.equal(st.stageNumber, i + 1);
    assert.equal(st.id, `tdff26-s${i + 1}`);
    assert.ok(st.route, `Stage ${st.stageNumber} must have its full pre-baked route embedded from JSON`);
    assert.ok(st.route.totalDistanceKm > 15, `Stage ${st.stageNumber} route must have valid distance`);
    assert.ok(st.route.sectors.length > 0, `Stage ${st.stageNumber} route must have sectors`);
  }

  const defaultWomens = getDefaultTourPresetForDivision('womens');
  assert.equal(defaultWomens.id, 'tour-de-france-femmes-2026');
});

test('normalizeRouteBanners clamps bounds, sorts ascending, and deduplicates overlapping banners', () => {
  const raw: CourseBanner[] = [
    { id: 'b2', type: 'kom', distanceKm: 52.0, name: 'Out of bounds Summit', category: 'cat1' },
    { id: 'b1', type: 'sprint', distanceKm: 14.34, name: 'Fukuoka Sprint' },
    { id: 'b1b', type: 'sprint', distanceKm: 14.38, name: 'Duplicate Nearby Sprint' },
    { id: 'b0', type: 'kom', distanceKm: 0.1, name: 'Too Early Climb', category: 'cat4' },
  ];

  const normalized = normalizeRouteBanners(raw, 40.0);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].distanceKm, 0.5);
  assert.equal(normalized[1].distanceKm, 14.3);
  assert.equal(normalized[1].name, 'Fukuoka Sprint');
  assert.equal(normalized[2].distanceKm, 39.5);
  assert.equal(normalized[2].category, 'cat1');
});

test('resolveRouteBanners preserves Classic 29km KOM fallback while respecting explicit custom banners', () => {
  const classicDefault = resolveRouteBanners(CLASSIC_ROUTE);
  assert.equal(classicDefault.length, 1);
  assert.equal(classicDefault[0].type, 'kom');
  assert.equal(classicDefault[0].distanceKm, 29.0);
  assert.equal(classicDefault[0].category, 'cat2');

  const routeWithEmptyExplicit = { ...CLASSIC_ROUTE, banners: [] };
  assert.equal(resolveRouteBanners(routeWithEmptyExplicit).length, 0);

  const customRoute = buildRouteFromSectors('custom-stage', 'Custom Stage', [
    { id: 's1', name: 'Flat Start', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 's2', name: 'Mt Aso', lengthKm: 12, avgGradient: 0.07, terrainStyle: 'steady', category: 'cat1' },
    { id: 's3', name: 'Run-in', lengthKm: 18, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  const detected = autoDetectRouteBanners(customRoute);
  assert.ok(detected.some((b) => b.type === 'kom' && b.category === 'cat1'));
  assert.ok(detected.some((b) => b.type === 'sprint'));

  const compacted = compactRouteForStorage({ ...customRoute, banners: detected });
  assert.equal(compacted.banners?.length, detected.length);
});

test('evaluateBannerCrossings awards points & bonuses using exact same-frame crossing order and never double-awards', () => {
  const { lockedRoster } = createTourLockedRoster('pro-tadej-pogacar');
  const riders = instantiateStagePelotonFromRoster(lockedRoster);

  // Pick 3 riders near a 10.0 km Sprint banner (10,000m)
  const rA = riders[0];
  const rB = riders[1];
  const rC = riders[2];

  const prevDistances: Record<string, number> = {};
  for (const r of riders) {
    r.distance = 5000;
    prevDistances[r.id] = 5000;
  }

  // rB started closer to 10,000m and crosses slightly earlier in the tick even if rA finishes tick farther ahead
  prevDistances[rB.id] = 9998;
  rB.distance = 10010; // crossFrac = 2/12 = 0.1667

  prevDistances[rA.id] = 9990;
  rA.distance = 10015; // crossFrac = 10/25 = 0.40

  prevDistances[rC.id] = 9995;
  rC.distance = 10005; // crossFrac = 5/10 = 0.50

  const banners: CourseBanner[] = [
    { id: 'sp-1', type: 'sprint', distanceKm: 10.0, name: 'Town Sprint' },
  ];
  const records: BannerCrossingRecord[] = [];

  const events1 = evaluateBannerCrossings(banners, prevDistances, riders, records);
  assert.equal(events1.length, 1);
  assert.equal(events1[0].firstCrossedByBanner, true);
  assert.deepEqual(
    records[0].riderOrderIds,
    [rB.id, rA.id, rC.id]
  );
  assert.equal(events1[0].awards[0].points, SPRINT_BANNER_POINTS[0]);
  assert.equal(events1[0].awards[0].bonusSeconds, SPRINT_BANNER_TIME_BONUSES[0]);
  assert.equal(events1[0].awards[1].points, SPRINT_BANNER_POINTS[1]);
  assert.equal(events1[0].awards[1].bonusSeconds, SPRINT_BANNER_TIME_BONUSES[1]);

  // Second tick: rB/rA/rC advance further — should NOT double count
  prevDistances[rB.id] = 10010;
  rB.distance = 10030;
  prevDistances[rA.id] = 10015;
  rA.distance = 10035;
  prevDistances[rC.id] = 10005;
  rC.distance = 10025;

  const events2 = evaluateBannerCrossings(banners, prevDistances, riders, records);
  assert.equal(events2.length, 0);
  assert.equal(records[0].riderOrderIds.length, 3);
});

test('computeReplenishedGlycogen scales linearly from 80% at 0% remaining to 100% at >=25% remaining and instantiateStagePelotonFromRoster resets W\' and gels', () => {
  assert.equal(computeReplenishedGlycogen(100), 100);
  assert.equal(computeReplenishedGlycogen(60), 100);
  assert.equal(computeReplenishedGlycogen(25), 100);
  assert.equal(computeReplenishedGlycogen(12.5), 90);
  assert.equal(computeReplenishedGlycogen(0), 80);

  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  assert.equal(lockedRoster.length, 24);

  // Verify 6 distinct teams with 4 riders each
  const teamCounts = new Map<string, number>();
  for (const r of lockedRoster) {
    teamCounts.set(r.team || '', (teamCounts.get(r.team || '') || 0) + 1);
  }
  assert.equal(teamCounts.size, 6);
  for (const count of teamCounts.values()) {
    assert.equal(count, 4);
  }

  const playerDef = lockedRoster.find((r) => r.isPlayer)!;
  initialStats[playerDef.id].lastGlycogenPercent = 12.5;
  initialStats[playerDef.id].startingGlycogenPct = 0.9;

  const stage2Peloton = instantiateStagePelotonFromRoster(lockedRoster, initialStats);
  const playerS2 = stage2Peloton.find((r) => r.isPlayer)!;
  assert.equal(playerS2.glycogenPercent, 90);
  assert.equal(playerS2.wPrimeBal, playerS2.wPrimeMax);
  assert.equal(playerS2.gelsRemaining, STARTING_GELS);
  assert.equal(playerS2.isBonked, false);
});

test('tallyStageBannerAndFinishScores and finalizeStageForTour compute categorized KOM, Sprint, Bonus Seconds, and GC order accurately', () => {
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const riders = instantiateStagePelotonFromRoster(lockedRoster);
  const r1 = riders.find((r) => r.isPlayer)!;
  const r2 = riders.find((r) => !r.isPlayer)!;

  r1.glycogenPercent = 40;
  r2.glycogenPercent = 56;

  const bannerCrossings: BannerCrossingRecord[] = [
    {
      bannerId: 'kom-hc',
      bannerName: 'Mount Aso HC',
      bannerType: 'kom',
      category: 'hc',
      distanceKm: 45,
      riderOrderIds: [r2.id, r1.id],
    },
    {
      bannerId: 'spr-1',
      bannerName: 'Kumamoto Sprint',
      bannerType: 'sprint',
      distanceKm: 20,
      riderOrderIds: [r1.id, r2.id],
    },
  ];

  // r1 wins stage in 3600s, r2 finishes 5s later (3605s)
  const finishers: RaceFinisher[] = [
    {
      riderId: r1.id,
      rank: 1,
      name: r1.name,
      lastName: 'Pogacar',
      team: r1.team || 'UAE',
      nationality: r1.nationality || 'SLO',
      jerseyColor: r1.jerseyColor,
      finishTimeSec: 3600,
      deltaSeconds: 0,
      deltaText: 'Winner',
      isPlayer: true,
    },
    {
      riderId: r2.id,
      rank: 2,
      name: r2.name,
      lastName: 'Rival',
      team: r2.team || 'Visma',
      nationality: r2.nationality || 'DEN',
      jerseyColor: r2.jerseyColor,
      finishTimeSec: 3605,
      deltaSeconds: 5,
      deltaText: '+5.0',
      isPlayer: false,
    },
  ];

  const scores = tallyStageBannerAndFinishScores(bannerCrossings, finishers);
  assert.equal(scores.komPointsByRider[r2.id], KOM_POINTS_BY_CATEGORY.hc[0]); // 20
  assert.equal(scores.komPointsByRider[r1.id], KOM_POINTS_BY_CATEGORY.hc[1]); // 15
  assert.equal(
    scores.sprintPointsByRider[r1.id],
    SPRINT_BANNER_POINTS[0] + FINISH_SPRINT_POINTS[0] // 10 + 15 = 25
  );
  assert.equal(
    scores.bonusSecondsByRider[r1.id],
    SPRINT_BANNER_TIME_BONUSES[0] + FINISH_TIME_BONUSES[0] // 3 + 10 = 13s
  );
  assert.equal(
    scores.bonusSecondsByRider[r2.id],
    SPRINT_BANNER_TIME_BONUSES[1] + FINISH_TIME_BONUSES[1] // 2 + 6 = 8s
  );

  const { updatedStats, stageResult } = finalizeStageForTour({
    stageNumber: 1,
    stageName: 'Stage 1 · Saga – Fukuoka',
    stageDistanceKm: 80,
    previousStats: initialStats,
    lockedRoster,
    riders,
    finishers,
    bannerCrossings,
  });

  assert.equal(stageResult.winnerId, r1.id);
  assert.equal(updatedStats[r1.id].netGcTimeSec, 3600 - 13);
  assert.equal(updatedStats[r2.id].netGcTimeSec, 3605 - 8);
  assert.equal(updatedStats[r1.id].lastGlycogenPercent, 40);

  const statsList = Object.values(updatedStats);
  const gc = getSortedGcStandings(statsList);
  const kom = getSortedKomStandings(statsList);
  const spr = getSortedSprintStandings(statsList);
  const teams = getSortedTeamStandings(statsList);

  assert.equal(gc[0].riderId, r1.id);
  assert.equal(kom[0].riderId, r2.id);
  assert.equal(spr[0].riderId, r1.id);
  assert.equal(teams.length, 6);

  // Virtual live stats check for Stage 2
  const virtual = computeLiveVirtualTourStats(updatedStats, riders, [], []);
  assert.equal(virtual.length, 24);
});

test('saveStageRace and loadStageRace round-trip between-stages and mid-stage snapshots accurately', () => {
  const storage = createMemoryStorage();
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const riders = instantiateStagePelotonFromRoster(lockedRoster);
  const player = riders.find((r) => r.isPlayer)!;
  player.distance = 23456.78;
  player.glycogenPercent = 64.5;
  player.gelsRemaining = 2;
  const teammate = riders.find((r) => r.isUserTeam && !r.isPlayer)!;
  teammate.manualOrderTimer = 245.5;
  teammate.manualOrderArmed = true;
  teammate.controlMode = 'manual';
  teammate.targetPower = 415;

  const customStageRoute = buildRouteFromSectors('s1-test', 'Test Stage 1', [
    { id: 'a', name: 'Flat', lengthKm: 40, avgGradient: 0, terrainStyle: 'steady' },
  ]);
  customStageRoute.banners = [
    { id: 'b1', type: 'kom', distanceKm: 20, name: 'Test KOM', category: 'cat3' },
  ];

  const snapshot = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 1842.5,
    winnerFinishTime: null,
    lastKomAnnounced: true,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: 'a',
    tacticalStatusText: 'Pulling in G1',
    feedStationsMeters: [25000],
    announcedFeedStations: new Set([25]),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [
      {
        bannerId: 'b1',
        bannerName: 'Test KOM',
        bannerType: 'kom',
        category: 'cat3',
        distanceKm: 20,
        riderOrderIds: [player.id],
      },
    ],
    commentary: [
      {
        id: 'c1',
        timestampSec: 1840,
        distanceKm: 23.4,
        message: 'Breakaway holds 15s.',
        importance: 'normal',
      },
    ],
    riders,
  });

  const saveData: StageRaceSaveData = {
    version: 1,
    tour: {
      ...TOUR_DE_FRANCE_FEMMES_2026_PRESET,
      stages: TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages.map((s, i) =>
        i === 0 ? { ...s, route: customStageRoute } : s
      ),
    },
    currentStageIndex: 0,
    phase: 'mid-stage',
    playerRiderId: 'pro-tadej-pogacar',
    difficulty: 'hard',
    lockedRoster,
    riderStats: initialStats,
    completedStages: [],
    midStageSnapshot: snapshot,
    updatedAt: Date.now(),
  };

  const savedRes = saveStageRace(saveData, storage);
  assert.equal(savedRes.ok, true);

  const loaded = loadStageRace(storage);
  assert.ok(loaded);
  assert.equal(loaded.phase, 'mid-stage');
  assert.equal(loaded.tour.stages[0].route?.banners?.[0]?.name, 'Test KOM');
  assert.ok(loaded.midStageSnapshot);
  assert.equal(loaded.midStageSnapshot.playerTeamOrder, 'sit-in');

  const restoredRiders = restoreMidStageRiders(loaded.lockedRoster, loaded.midStageSnapshot.riders);
  const restoredPlayer = restoredRiders.find((r) => r.isPlayer)!;
  assert.equal(restoredPlayer.distance, 23456.78);
  assert.equal(restoredPlayer.glycogenPercent, 64.5);
  assert.equal(restoredPlayer.gelsRemaining, 2);

  const restoredMate = restoredRiders.find((r) => r.id === teammate.id)!;
  assert.equal(restoredMate.manualOrderTimer, 245.5);
  assert.equal(restoredMate.manualOrderArmed, true);
  assert.equal(restoredMate.controlMode, 'manual');
  assert.equal(restoredMate.targetPower, 415);

  clearStageRace(storage);
  assert.equal(loadStageRace(storage), null);
});

test('Time formatting helpers produce clean cycling clock strings', () => {
  assert.equal(formatTourTime(3665), "1h 01'05\"");
  assert.equal(formatTourTime(754), "12'34\"");
  assert.equal(formatTimeGap(0), '—');
  assert.equal(formatTimeGap(14), '+14"');
  assert.equal(formatTimeGap(125), "+2'05\"");
});

test('applyUciThreeSecondRule groups continuous <3.0s finishers into identical GC bunch times', () => {
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const riders = instantiateStagePelotonFromRoster(lockedRoster);
  const makeFinisher = (idx: number, finishTimeSec: number): RaceFinisher => ({
    riderId: riders[idx].id,
    rank: idx + 1,
    name: riders[idx].name,
    lastName: `Rider${idx}`,
    team: riders[idx].team || 'TeamA',
    nationality: riders[idx].nationality || 'FRA',
    jerseyColor: riders[idx].jerseyColor,
    finishTimeSec,
    deltaSeconds: finishTimeSec - 1000,
    deltaText: idx === 0 ? 'Winner' : `+${(finishTimeSec - 1000).toFixed(1)}`,
    isPlayer: riders[idx].isPlayer,
  });

  // Chain: 1000.0 -> 1002.0 (gap 2.0) -> 1004.2 (gap 2.2) -> [break >= 3s] -> 1007.5 (gap 3.3) -> 1009.1 (gap 1.6)
  const raw: RaceFinisher[] = [
    makeFinisher(0, 1000.0),
    makeFinisher(1, 1002.0),
    makeFinisher(2, 1004.2),
    makeFinisher(3, 1007.5),
    makeFinisher(4, 1009.1),
  ];

  const grouped = applyUciThreeSecondRule(raw);
  assert.equal(grouped[0].gcFinishTimeSec, 1000.0);
  assert.equal(grouped[0].deltaText, 'Winner');

  assert.equal(grouped[1].gcFinishTimeSec, 1000.0);
  assert.equal(grouped[1].deltaText, 'ST');
  assert.equal(grouped[1].deltaSeconds, 0);

  // Even though finisher 2 is +4.2s raw behind winner, gap to finisher 1 is 2.2s (<3s), so ST!
  assert.equal(grouped[2].gcFinishTimeSec, 1000.0);
  assert.equal(grouped[2].deltaText, 'ST');

  // Finisher 3 is +3.3s behind finisher 2 (>=3.0s) -> starts new bunch at 1007.5
  assert.equal(grouped[3].gcFinishTimeSec, 1007.5);
  assert.equal(grouped[3].deltaSeconds, 7.5);
  assert.equal(grouped[3].deltaText, '+7.5');

  // Finisher 4 is +1.6s behind finisher 3 (<3.0s) -> inherits 1007.5
  assert.equal(grouped[4].gcFinishTimeSec, 1007.5);
  assert.equal(grouped[4].deltaSeconds, 7.5);
  assert.equal(grouped[4].deltaText, '+7.5');

  // Verify finalizeStageForTour applies gcFinishTimeSec minus individual finish bonus seconds
  const { updatedStats } = finalizeStageForTour({
    stageNumber: 1,
    stageName: 'UCI Bunch Test Stage',
    stageDistanceKm: 40,
    previousStats: initialStats,
    lockedRoster,
    riders,
    finishers: grouped,
    bannerCrossings: [],
  });
  assert.equal(updatedStats[riders[0].id].stageTimeSumSec, 1000.0);
  assert.equal(updatedStats[riders[2].id].stageTimeSumSec, 1000.0);
  assert.equal(updatedStats[riders[2].id].netGcTimeSec, 1000.0 - FINISH_TIME_BONUSES[2]);
  assert.equal(updatedStats[riders[4].id].stageTimeSumSec, 1007.5);
});

test('inferDefaultFinishPoints, resolveStageFinishPoints, and tallyStageBannerAndFinishScores handle Sprint, KOM, and Neither finish modes', () => {
  const flatRoute = buildRouteFromSectors('flat-finish', 'Flat Stage', [
    { id: 'f1', name: 'Plain', lengthKm: 30, avgGradient: 0.004, terrainStyle: 'steady' },
  ]);
  const summitRoute = buildRouteFromSectors('summit-finish', 'Summit Stage', [
    { id: 'f1', name: 'Valley', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 'f2', name: 'Col Finale', lengthKm: 8, avgGradient: 0.075, terrainStyle: 'steady', category: 'cat1' },
  ]);

  assert.equal(inferDefaultFinishPoints(flatRoute).finishPointsType, 'sprint');
  const inferredSummit = inferDefaultFinishPoints(summitRoute);
  assert.equal(inferredSummit.finishPointsType, 'kom');
  assert.equal(inferredSummit.finishKomCategory, 'cat1');

  const { lockedRoster } = createTourLockedRoster('pro-tadej-pogacar');
  const riders = instantiateStagePelotonFromRoster(lockedRoster);
  const finishers: RaceFinisher[] = [
    {
      riderId: riders[0].id,
      rank: 1,
      name: riders[0].name,
      lastName: 'First',
      team: riders[0].team || 'T1',
      nationality: 'SLO',
      jerseyColor: riders[0].jerseyColor,
      finishTimeSec: 2000,
      gcFinishTimeSec: 2000,
      deltaSeconds: 0,
      deltaText: 'Winner',
      isPlayer: true,
    },
    {
      riderId: riders[1].id,
      rank: 2,
      name: riders[1].name,
      lastName: 'Second',
      team: riders[1].team || 'T2',
      nationality: 'FRA',
      jerseyColor: riders[1].jerseyColor,
      finishTimeSec: 2001,
      gcFinishTimeSec: 2000,
      deltaSeconds: 0,
      deltaText: 'ST',
      isPlayer: false,
    },
  ];

  // 1) Sprint finish: awards modest Sprint points (15, 12) + time bonuses (10s, 6s), 0 KOM pts
  const sprintScores = tallyStageBannerAndFinishScores([], finishers, {
    finishPointsType: 'sprint',
  });
  assert.equal(sprintScores.sprintPointsByRider[riders[0].id], 15);
  assert.equal(sprintScores.sprintPointsByRider[riders[1].id], 12);
  assert.equal(sprintScores.komPointsByRider[riders[0].id] || 0, 0);
  assert.equal(sprintScores.bonusSecondsByRider[riders[0].id], 10);

  // 2) Summit KOM Cat 1 finish: awards Cat 1 KOM points (10, 8), 0 Sprint pts, keeps bonuses
  const resolvedSummit = resolveStageFinishPoints(summitRoute);
  const komScores = tallyStageBannerAndFinishScores([], finishers, resolvedSummit);
  assert.equal(komScores.komPointsByRider[riders[0].id], KOM_POINTS_BY_CATEGORY.cat1[0]);
  assert.equal(komScores.komPointsByRider[riders[1].id], KOM_POINTS_BY_CATEGORY.cat1[1]);
  assert.equal(komScores.sprintPointsByRider[riders[0].id] || 0, 0);
  assert.equal(komScores.bonusSecondsByRider[riders[0].id], 10);

  // 3) Neither finish: 0 Sprint & 0 KOM finish pts, finish bonuses still apply
  const neitherScores = tallyStageBannerAndFinishScores([], finishers, {
    finishPointsType: 'neither',
  });
  assert.equal(neitherScores.sprintPointsByRider[riders[0].id] || 0, 0);
  assert.equal(neitherScores.komPointsByRider[riders[0].id] || 0, 0);
  assert.equal(neitherScores.bonusSecondsByRider[riders[0].id], 10);
});

test('resolveActiveStageRaceJerseys enforces Stage 2+ gating, >0 points, and pro-cycling Yellow > Green > Red delegation', () => {
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const ids = lockedRoster.slice(0, 4).map((r) => r.id);
  const [rA, rB, rC, rD] = ids;

  // 1) Stage 1 (no completed stages): zero jerseys assigned
  assert.deepEqual(resolveActiveStageRaceJerseys(undefined, 0), {});
  assert.deepEqual(resolveActiveStageRaceJerseys(initialStats, 0), {});
  assert.deepEqual(resolveActiveStageRaceJerseys(initialStats), {});

  // Helper to clone stats with Stage 1 completed
  const buildPostStage1Stats = () => {
    const stats = structuredClone(initialStats);
    lockedRoster.forEach((r, idx) => {
      stats[r.id].stageTimeSumSec = 3600 + idx * 10;
      stats[r.id].netGcTimeSec = 3600 + idx * 10;
      stats[r.id].stageRanks = [idx + 1];
      stats[r.id].sprintPoints = 0;
      stats[r.id].komPoints = 0;
    });
    return stats;
  };

  // 2) Distinct leaders on Stage 2+
  const distinctStats = buildPostStage1Stats();
  distinctStats[rA].netGcTimeSec = 3590; // GC #1
  distinctStats[rB].sprintPoints = 25;   // Sprint #1
  distinctStats[rC].komPoints = 12;      // KOM #1

  const distinct = resolveActiveStageRaceJerseys(distinctStats, 1);
  assert.deepEqual(distinct[rA], { jersey: 'gc', isDelegated: false });
  assert.deepEqual(distinct[rB], { jersey: 'sprint', isDelegated: false });
  assert.deepEqual(distinct[rC], { jersey: 'kom', isDelegated: false });
  assert.equal(Object.keys(distinct).length, 3);
  assert.equal(getStageRaceJerseyTooltip('gc', false), 'Yellow Jersey — GC Leader');

  // 3) Triple-crown leader passes Green to Sprint #2 and Red to KOM #3 when Sprint #2 is also KOM #2
  const tripleStats = buildPostStage1Stats();
  tripleStats[rA].netGcTimeSec = 3580; // GC #1
  tripleStats[rA].sprintPoints = 40;   // Sprint #1
  tripleStats[rA].komPoints = 20;      // KOM #1
  tripleStats[rB].sprintPoints = 25;   // Sprint #2 -> wears Green (delegated)
  tripleStats[rB].komPoints = 15;      // KOM #2 -> skipped because already wearing Green
  tripleStats[rC].komPoints = 8;       // KOM #3 -> wears Red (delegated)

  const delegated = resolveActiveStageRaceJerseys(tripleStats, 1);
  assert.deepEqual(delegated[rA], { jersey: 'gc', isDelegated: false });
  assert.deepEqual(delegated[rB], { jersey: 'sprint', isDelegated: true });
  assert.deepEqual(delegated[rC], { jersey: 'kom', isDelegated: true });
  assert.equal(delegated[rD], undefined);
  assert.equal(getStageRaceJerseyTooltip('sprint', true), 'Green Jersey (Points) — worn by delegation');

  // 4) Zero-point cutoff: if only GC #1 has sprint points and nobody has KOM points, Green and Red stay hidden
  const zeroCutoffStats = buildPostStage1Stats();
  zeroCutoffStats[rA].netGcTimeSec = 3580;
  zeroCutoffStats[rA].sprintPoints = 20; // Only rider with sprint pts, but wears Yellow
  // Everyone else has 0 sprintPoints and 0 komPoints
  const zeroCutoff = resolveActiveStageRaceJerseys(zeroCutoffStats, 1);
  assert.deepEqual(zeroCutoff[rA], { jersey: 'gc', isDelegated: false });
  assert.equal(Object.keys(zeroCutoff).length, 1);
});

test('instantiateStagePelotonFromRoster and mid-stage snapshot save/restore preserve and recover activeJersey dots', () => {
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const [rA, rB, rC] = lockedRoster.slice(0, 3).map((r) => r.id);

  // Stage 1 peloton has zero active jerseys
  const stage1Peloton = instantiateStagePelotonFromRoster(lockedRoster, undefined, undefined, 0);
  assert.equal(stage1Peloton.filter((r) => r.activeJersey).length, 0);

  // Build Stage 2 standings where rA leads GC & Sprint, rB is Sprint #2, rC is KOM #1
  const postStage1Stats = structuredClone(initialStats);
  lockedRoster.forEach((r, idx) => {
    postStage1Stats[r.id].stageTimeSumSec = 3600 + idx * 10;
    postStage1Stats[r.id].netGcTimeSec = 3600 + idx * 10;
    postStage1Stats[r.id].stageRanks = [idx + 1];
  });
  postStage1Stats[rA].netGcTimeSec = 3580;
  postStage1Stats[rA].sprintPoints = 30;
  postStage1Stats[rB].sprintPoints = 18;
  postStage1Stats[rC].komPoints = 10;

  const stage2Peloton = instantiateStagePelotonFromRoster(lockedRoster, postStage1Stats, undefined, 1);
  const riderA = stage2Peloton.find((r) => r.id === rA)!;
  const riderB = stage2Peloton.find((r) => r.id === rB)!;
  const riderC = stage2Peloton.find((r) => r.id === rC)!;
  assert.equal(riderA.activeJersey, 'gc');
  assert.equal(riderA.activeJerseyDelegated, false);
  assert.equal(riderB.activeJersey, 'sprint');
  assert.equal(riderB.activeJerseyDelegated, true);
  assert.equal(riderC.activeJersey, 'kom');
  assert.equal(riderC.activeJerseyDelegated, false);

  // Round-trip mid-stage snapshot preserves jersey metadata
  const serialized = serializeMidStageRiders(stage2Peloton);
  const restored = restoreMidStageRiders(lockedRoster, serialized);
  assert.equal(restored.find((r) => r.id === rA)?.activeJersey, 'gc');
  assert.equal(restored.find((r) => r.id === rB)?.activeJersey, 'sprint');
  assert.equal(restored.find((r) => r.id === rB)?.activeJerseyDelegated, true);
  assert.equal(restored.find((r) => r.id === rC)?.activeJersey, 'kom');

  // Legacy snapshot lacking activeJersey recovers cleanly from fallbackJerseys
  const legacySnapshots = serialized.map((s) => {
    const copy = { ...s };
    delete copy.activeJersey;
    delete copy.activeJerseyDelegated;
    return copy;
  });
  const fallbackJerseys = resolveActiveStageRaceJerseys(postStage1Stats, 1);
  const restoredLegacy = restoreMidStageRiders(lockedRoster, legacySnapshots, undefined, fallbackJerseys);
  assert.equal(restoredLegacy.find((r) => r.id === rA)?.activeJersey, 'gc');
  assert.equal(restoredLegacy.find((r) => r.id === rB)?.activeJersey, 'sprint');
  assert.equal(restoredLegacy.find((r) => r.id === rB)?.activeJerseyDelegated, true);
  assert.equal(restoredLegacy.find((r) => r.id === rC)?.activeJersey, 'kom');
});

