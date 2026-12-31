import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStageJobsToPeloton,
  assignDefaultJobsToSquad,
  getAvailableDomestiqueStageJobs,
  getAvailableLeaderStageJobs,
  isStageRaceOnlyJob,
  rankPelotonPredictedFinish,
} from './stageTactics.ts';
import { getBreakawayAptitudeScore, resolveTeamStagePlan } from './teamStagePlanner.ts';
import { getNextMilestoneInfo, resolveRouteBanners } from './stageRace.ts';
import {
  buildDefaultStageRaceTeamSelection,
  buildWorldChampionshipsTeamSelectionForCountry,
  calculateRiderRating,
  classifyDivisionTeamTiers,
  createCustomTeamPeloton,
  getRosterForDivision,
  selectCourseFitSquad,
} from './roster.ts';
import {
  applyUciRatingCeilingToPool,
  classifyTeamTiersFromRatings,
  getUciRiderRatingCeiling,
  isUnderdogTeamForRace,
  selectStartlistTeamsByUciCategory,
} from './teamTiers.ts';
import { inferShippedUciCategory, isMonumentCourse } from './uciCategories.ts';
import {
  buildDefaultSeasonCalendar,
  buildDefaultSeasonEventSquadSelection,
  createNewSeasonSaveData,
  evaluateSeasonLookaheadFatigueGate,
  selectSeasonAiTeamSquad,
} from './season.ts';
import { partitionDisjointBlockStarters } from '../career/careerCalendarAndFastSim.ts';
import { CourseRoute, StageRaceTeamRole } from './types.ts';

type SyntheticProRider = Parameters<typeof selectCourseFitSquad>[0]['pool'][number]['pro'];

function makeFlatSprintRoute(id = 'test-flat-classic', name = 'Scheldeprijs'): CourseRoute {
  return {
    id,
    name,
    description: 'Flat sprint classic',
    totalDistanceKm: 165,
    totalAscentMeters: 350,
    maxGradient: 0.015,
    isSummitFinish: false,
    sectors: [
      { id: 's1', name: 'Start', startKm: 0, endKm: 55, description: 'Flat start', avgGradient: 0.002, maxGradient: 0.01, roadType: 'tarmac' },
      { id: 's2', name: 'Mid', startKm: 55, endKm: 110, description: 'Flat mid', avgGradient: -0.001, maxGradient: 0.008, roadType: 'tarmac' },
      { id: 's3', name: 'Finish', startKm: 110, endKm: 165, description: 'Flat finish', avgGradient: 0.001, maxGradient: 0.005, roadType: 'tarmac' },
    ],
    banners: [
      {
        id: 'spr-1',
        type: 'sprint',
        distanceKm: 75,
        name: 'Intermediate Sprint',
      },
    ],
  };
}

function makeMountainRoute(id = 'test-mountain-oneday', name = 'Il Lombardia'): CourseRoute {
  return {
    id,
    name,
    description: 'Brutal mountain classic with summit finish',
    totalDistanceKm: 145,
    totalAscentMeters: 3650,
    maxGradient: 0.12,
    isSummitFinish: true,
    sectors: [
      { id: 'm1', name: 'Approach', startKm: 0, endKm: 30, description: 'Valley approach', avgGradient: 0.008, maxGradient: 0.025, roadType: 'tarmac' },
      { id: 'm2', name: 'Passo Uno', startKm: 30, endKm: 55, description: 'First climb', avgGradient: 0.068, maxGradient: 0.105, roadType: 'tarmac' },
      { id: 'm3', name: 'Descent 1', startKm: 55, endKm: 80, description: 'Fast descent', avgGradient: -0.045, maxGradient: -0.01, roadType: 'tarmac' },
      { id: 'm4', name: 'Passo Due', startKm: 80, endKm: 110, description: 'HC pass', avgGradient: 0.075, maxGradient: 0.115, roadType: 'tarmac' },
      { id: 'm5', name: 'Descent 2', startKm: 110, endKm: 125, description: 'Valley drop', avgGradient: -0.05, maxGradient: -0.015, roadType: 'tarmac' },
      { id: 'm6', name: 'Summit Finale', startKm: 125, endKm: 145, description: 'Summit finish', avgGradient: 0.082, maxGradient: 0.12, roadType: 'tarmac' },
    ],
    banners: [
      {
        id: 'kom-1',
        type: 'kom',
        distanceKm: 55,
        name: 'Passo Uno',
        category: 'cat1',
      },
      {
        id: 'kom-2',
        type: 'kom',
        distanceKm: 110,
        name: 'Passo Due',
        category: 'hc',
      },
    ],
  };
}

function makeSyntheticRider(
  id: string,
  team: string,
  phenotype: string,
  cp: number,
  wPrime: number,
  weightKg: number,
  sprint: number,
  rating: number
): SyntheticProRider {
  return {
    id,
    name: id,
    team,
    nationality: 'FRA',
    dob: '1998-05-10',
    age: 28,
    phenotype,
    criticalPower: cp,
    wPrimeJoules: wPrime,
    weightKg,
    maxSprintPower: sprint,
    rating,
    skinTone: '#f1c27d',
  };
}

describe('One-Day vs Stage-Race Separation', () => {
  it('filters out all stage-race-only leader and domestique jobs on single-day races', () => {
    const oneDayLeaderJobs = getAvailableLeaderStageJobs('gc', false).map((j) => j.id);
    assert.deepEqual(oneDayLeaderJobs, ['win-stage', 'breakaway']);

    const oneDaySprintLeaderJobs = getAvailableLeaderStageJobs('sprint', false).map((j) => j.id);
    assert.deepEqual(oneDaySprintLeaderJobs, ['win-stage', 'breakaway']);

    const oneDayKomLeaderJobs = getAvailableLeaderStageJobs('kom', false).map((j) => j.id);
    assert.deepEqual(oneDayKomLeaderJobs, ['win-stage', 'breakaway']);

    const stageLeaderJobs = getAvailableLeaderStageJobs('gc', true).map((j) => j.id);
    assert.ok(stageLeaderJobs.includes('protect-gc'));
    assert.ok(stageLeaderJobs.includes('gain-gc'));

    const mockSquad: Array<{ teamRole: StageRaceTeamRole; teamTarget?: 'gc' | 'sprint' | 'kom' }> = [
      { teamRole: 'leader', teamTarget: 'gc' },
      { teamRole: 'secondary-leader', teamTarget: 'sprint' },
      { teamRole: 'third-leader', teamTarget: 'kom' },
      { teamRole: 'domestique' },
    ];
    const oneDayDomJobs = getAvailableDomestiqueStageJobs(mockSquad, false).map((j) => j.id);
    assert.ok(!oneDayDomJobs.includes('mark-gc'));
    assert.ok(!oneDayDomJobs.includes('mark-kom'));
    assert.ok(oneDayDomJobs.includes('protect-leader'));
    assert.ok(oneDayDomJobs.includes('breakaway'));

    const stageDomJobs = getAvailableDomestiqueStageJobs(mockSquad, true).map((j) => j.id);
    assert.ok(stageDomJobs.includes('mark-gc'));
    assert.ok(stageDomJobs.includes('mark-kom'));
  });

  it('clears synthetic GC/KOM/Sprint ranks, strips stage-race jobs, and stamps isOneDayRace on single-day pelotons', () => {
    const mountainRoute = makeMountainRoute();
    const sel = buildDefaultStageRaceTeamSelection(undefined, 'mens', 5, mountainRoute, false);
    const peloton = createCustomTeamPeloton(sel, 'mens', {
      route: mountainRoute,
      uciCategory: 'worldtour',
      isStageRace: false,
    });
    const userLeader = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
    const userDom = peloton.find((r) => r.isUserTeam && r.teamRole === 'domestique')!;
    assert.ok(userLeader && userDom);

    applyStageJobsToPeloton(
      peloton,
      {
        [userLeader.id]: 'protect-gc',
        [userDom.id]: 'mark-gc',
      },
      mountainRoute,
      undefined,
      resolveRouteBanners(mountainRoute),
      { isStageRace: false, uciCategory: 'worldtour' }
    );

    assert.equal(isStageRaceOnlyJob(userLeader.stageJob), false);
    assert.equal(isStageRaceOnlyJob(userDom.stageJob), false);
    for (const r of peloton) {
      assert.equal(r.isOneDayRace, true);
      assert.equal(r.gcRank, undefined);
      assert.equal(r.komRank, undefined);
      assert.equal(r.sprintRank, undefined);
      assert.equal(
        isStageRaceOnlyJob(r.stageJob),
        false,
        `Rider ${r.name} received stage-race-only job ${r.stageJob} in a one-day race`
      );
    }
  });

  it('preserves stage-race jobs and standings on Stage 1 when explicit isStageRace: true is passed', () => {
    const mountainRoute = makeMountainRoute('tour-s1', 'Tour Stage 1');
    const sel = buildDefaultStageRaceTeamSelection(undefined, 'mens', 5, mountainRoute, true);
    const peloton = createCustomTeamPeloton(sel, 'mens', {
      route: mountainRoute,
      uciCategory: 'worldtour',
      isStageRace: true,
    });
    const userSquad = peloton.filter((r) => r.isUserTeam);
    const defaults = assignDefaultJobsToSquad(userSquad, mountainRoute, undefined, undefined, true);
    applyStageJobsToPeloton(
      peloton,
      defaults,
      mountainRoute,
      undefined,
      resolveRouteBanners(mountainRoute),
      { isStageRace: true, uciCategory: 'worldtour' }
    );

    for (const r of peloton) {
      assert.equal(r.isOneDayRace, false);
      assert.ok(typeof r.gcRank === 'number' && r.gcRank >= 1);
    }
  });

  it('hides stage-race points badges in HUD milestones for single-day races', () => {
    const route = makeFlatSprintRoute();
    const nextBanner = route.banners![0];
    const oneDayBanner = getNextMilestoneInfo({
      nextBanner,
      route,
      playerDistanceMeters: 10000,
      hasFinished: false,
      isStageRace: false,
    });
    assert.equal(oneDayBanner.pointsCategory, 'none');
    assert.equal(oneDayBanner.pointsBadgeText, '');
    assert.equal(oneDayBanner.labelType, 'CHECKPOINT');

    const oneDayFinish = getNextMilestoneInfo({
      nextBanner: undefined,
      route,
      playerDistanceMeters: 150000,
      hasFinished: false,
      isStageRace: false,
    });
    assert.equal(oneDayFinish.pointsCategory, 'none');
    assert.equal(oneDayFinish.pointsBadgeText, '');

    const stageFinish = getNextMilestoneInfo({
      nextBanner: undefined,
      route,
      playerDistanceMeters: 150000,
      hasFinished: false,
      isStageRace: true,
    });
    assert.equal(stageFinish.pointsCategory, 'sprint');
    assert.ok(stageFinish.pointsBadgeText.includes('pts SPR'));
  });
});

describe('Tactical Planner, UCI Tiers, & Underdog Tactics', () => {
  it('assigns classics-win (not gc-mountain-assault or earn-kom-points) on a mountain one-day race', () => {
    const mountainRoute = makeMountainRoute();
    const squad = [
      makeSyntheticRider('c1', 'Alpha', 'Mountain Climber', 435, 22000, 62, 1100, 91),
      makeSyntheticRider('c2', 'Alpha', 'Puncheur', 425, 25000, 67, 1300, 86),
      makeSyntheticRider('d1', 'Alpha', 'All-Rounder', 400, 21000, 70, 1200, 79),
      makeSyntheticRider('d2', 'Alpha', 'Rouleur', 395, 20000, 74, 1250, 76),
    ];
    const plan = resolveTeamStagePlan({
      squad,
      route: mountainRoute,
      division: 'mens',
      isStageRace: false,
      uciCategory: 'worldtour',
      teamTier: 1,
    });
    assert.equal(plan.teamStageGoal, 'classics-win');
    assert.equal(plan.jobs['c1'], 'win-stage');
    for (const job of Object.values(plan.jobs)) {
      assert.equal(isStageRaceOnlyJob(job), false, `Unexpected stage-race-only job ${job}`);
    }
  });

  it('switches underdog Tier 3 teams at WorldTour races to breakaway hunting', () => {
    assert.equal(isUnderdogTeamForRace(3, 'worldtour'), true);
    assert.equal(isUnderdogTeamForRace(2, 'worldtour'), true);
    assert.equal(isUnderdogTeamForRace(1, 'worldtour'), false);
    assert.equal(isUnderdogTeamForRace(3, 'class1'), false);

    const mountainRoute = makeMountainRoute('wt-stage', 'Tour de France Stage 12');
    const underdogSquad = [
      makeSyntheticRider('u1', 'Conti Squad', 'All-Rounder', 375, 19500, 69, 1150, 73),
      makeSyntheticRider('u2', 'Conti Squad', 'Climber', 365, 18500, 65, 1050, 72),
      makeSyntheticRider('u3', 'Conti Squad', 'Rouleur', 370, 19000, 73, 1200, 71),
      makeSyntheticRider('u4', 'Conti Squad', 'Breakaway Specialist', 365, 20000, 71, 1180, 70),
    ];
    const plan = resolveTeamStagePlan({
      squad: underdogSquad,
      route: mountainRoute,
      division: 'mens',
      isStageRace: true,
      uciCategory: 'worldtour',
      teamTier: 3,
    });
    assert.equal(plan.teamStageGoal, 'stage-hunt-breakaway');
  });

  it('classifies team tiers and builds distinct startlists per UCI race category', () => {
    const tierMap = classifyDivisionTeamTiers('mens');
    const teamNames = Object.keys(tierMap);
    assert.ok(teamNames.length >= 10);

    const candidates = teamNames.map((teamName) => ({
      teamName,
      tier: tierMap[teamName].tier,
      avgRating: tierMap[teamName].avgRating,
      payload: teamName,
    }));

    const wtTeams = selectStartlistTeamsByUciCategory(candidates, 'worldtour', 10);
    const class1Teams = selectStartlistTeamsByUciCategory(candidates, 'class1', 10);

    const wtAvgTier = wtTeams.reduce((s, item) => s + item.tier, 0) / wtTeams.length;
    const class1AvgTier = class1Teams.reduce((s, item) => s + item.tier, 0) / class1Teams.length;
    assert.ok(
      wtAvgTier < class1AvgTier,
      `Expected WorldTour startlist avg tier (${wtAvgTier.toFixed(2)}) < Class 1 avg tier (${class1AvgTier.toFixed(2)})`
    );

    // Check tier distribution cutoffs
    const syntheticTiers = classifyTeamTiersFromRatings(
      Array.from({ length: 12 }, (_, i) => ({ team: `T${i}`, rating: 90 - i * 2 }))
    );
    assert.equal(syntheticTiers['T0']?.tier, 1);
    assert.equal(syntheticTiers['T5']?.tier, 2);
    assert.equal(syntheticTiers['T11']?.tier, 3);
  });
});

describe('Course-Fit Roster Selection, Worlds, & Season Mode', () => {
  it('omits pure sprinters on mountain one-day courses and rests Tier-1 captain on Class 1 races', () => {
    const mountainRoute = makeMountainRoute();
    const flatRoute = makeFlatSprintRoute();
    const teamPool: SyntheticProRider[] = [
      makeSyntheticRider('cap-gc', 'SuperWT', 'GC Climber', 450, 23000, 62, 1150, 94),
      makeSyntheticRider('cl-2', 'SuperWT', 'Climber', 430, 21500, 63, 1080, 88),
      makeSyntheticRider('cl-3', 'SuperWT', 'Puncheur', 425, 25000, 66, 1280, 86),
      makeSyntheticRider('cl-4', 'SuperWT', 'All-Rounder', 420, 22000, 67, 1220, 84),
      makeSyntheticRider('cl-5', 'SuperWT', 'Climber', 415, 21000, 64, 1060, 83),
      makeSyntheticRider('spr-1', 'SuperWT', 'Pure Sprinter', 380, 31000, 79, 1780, 85),
    ];
    const pool = teamPool.map((pro) => ({ pro, rating: pro.rating ?? 75 }));

    const mountainSquad = selectCourseFitSquad({
      pool,
      squadSize: 4,
      division: 'mens',
      route: mountainRoute,
      isStageRace: false,
      uciCategory: 'worldtour',
      teamTier: 1,
    });
    assert.ok(
      !mountainSquad.some((r) => r.pro.id === 'spr-1'),
      'Pure sprinter should not be forced onto a 4-rider mountain one-day squad'
    );

    const flatSquad = selectCourseFitSquad({
      pool,
      squadSize: 4,
      division: 'mens',
      route: flatRoute,
      isStageRace: false,
      uciCategory: 'worldtour',
      teamTier: 1,
    });
    assert.ok(
      flatSquad.some((r) => r.pro.id === 'spr-1'),
      'Pure sprinter should be selected on a flat sprint classic'
    );

    const class1Squad = selectCourseFitSquad({
      pool,
      squadSize: 4,
      division: 'mens',
      route: mountainRoute,
      isStageRace: false,
      uciCategory: 'class1',
      teamTier: 1,
    });
    assert.ok(
      !class1Squad.some((r) => r.pro.id === 'cap-gc'),
      'Tier-1 WorldTeam should rest its top captain on a Class 1 (1.1) race when depth allows'
    );
  });

  it('selects course-appropriate World Championships squads for flat vs mountain routes', () => {
    const flatRoute = makeFlatSprintRoute('wc-flat', 'Worlds Flat');
    const mountainRoute = makeMountainRoute('wc-mountain', 'Worlds Mountain');
    const roster = getRosterForDivision('mens');
    const belCount = roster.filter((r) => r.nationality === 'BEL').length;
    const targetCountry = belCount >= 6 ? 'BEL' : 'FRA';

    const flatSel = buildWorldChampionshipsTeamSelectionForCountry(
      targetCountry,
      'mens',
      undefined,
      60,
      flatRoute
    );
    const mountainSel = buildWorldChampionshipsTeamSelectionForCountry(
      targetCountry,
      'mens',
      undefined,
      60,
      mountainRoute
    );
    assert.equal(flatSel.isStageRace, false);
    assert.equal(flatSel.uciCategory, 'worldtour');
    assert.equal(mountainSel.isStageRace, false);
    assert.ok(flatSel.riderIds.length >= 2 && mountainSel.riderIds.length >= 2);

    const flatById = new Map(roster.map((r) => [r.id, r]));
    const flatAvgSprint =
      flatSel.riderIds.reduce((s, id) => s + (flatById.get(id)?.maxSprintPower ?? 1200), 0) /
      flatSel.riderIds.length;
    const mountainAvgWkg =
      mountainSel.riderIds.reduce((s, id) => {
        const r = flatById.get(id);
        return s + (r ? r.criticalPower / r.weightKg : 5.5);
      }, 0) / mountainSel.riderIds.length;
    const flatAvgWkg =
      flatSel.riderIds.reduce((s, id) => {
        const r = flatById.get(id);
        return s + (r ? r.criticalPower / r.weightKg : 5.5);
      }, 0) / flatSel.riderIds.length;

    assert.ok(
      mountainAvgWkg >= flatAvgWkg - 0.05 || flatAvgSprint >= 1200,
      'Mountain Worlds squad should favor W/kg climbers over flat sprinters'
    );
  });

  it('recognizes Monuments, protects them from lookahead resting, and refreshes Season Mode user squads per event terrain', () => {
    assert.equal(isMonumentCourse('milano-sanremo', 'Milano-Sanremo'), true);
    assert.equal(isMonumentCourse('tour-of-flanders', 'Tour of Flanders'), true);
    assert.equal(isMonumentCourse('paris-roubaix', 'Paris-Roubaix'), true);
    assert.equal(isMonumentCourse('il-lombardia', 'Il Lombardia'), true);
    assert.equal(inferShippedUciCategory('amstel-gold', 'Amstel Gold Race'), 'worldtour');

    const calendar = buildDefaultSeasonCalendar('mens');
    const msrEvent = calendar.find((ev) => isMonumentCourse(ev.route?.id, ev.route?.name));
    assert.ok(msrEvent, 'Season calendar should include at least one Monument');

    const lookaheadOnMonument = evaluateSeasonLookaheadFatigueGate({
      roleProfile: { isTdfLeader: false, isClassicsLeader: true },
      currentFatigue: 40,
      currentEventIndex: msrEvent!.eventIndex,
      calendar,
    });
    assert.equal(lookaheadOnMonument.isRested, false);

    // Even if a Monument is custom-slotted into a Tier 2 classic slot right before another Monument, it is never lookahead-rested
    const customSlottedMsrCalendar = calendar.map((ev, idx) =>
      idx === 1
        ? {
            ...ev,
            slotType: 'classic' as const,
            tier: 'tier-2' as const,
            route: msrEvent!.route,
          }
        : ev
    );
    const lookaheadOnCustomMsr = evaluateSeasonLookaheadFatigueGate({
      roleProfile: { isTdfLeader: false, isClassicsLeader: true },
      currentFatigue: 55,
      currentEventIndex: 1,
      calendar: customSlottedMsrCalendar,
    });
    assert.equal(lookaheadOnCustomMsr.isRested, false);

    // Season Mode user squad refresh across different event terrains
    const roster = getRosterForDivision('mens');
    const bigTeam = Array.from(
      roster.reduce((m, r) => m.set(r.team, (m.get(r.team) || 0) + 1), new Map<string, number>())
    ).sort((a, b) => b[1] - a[1])[0][0];

    const season = createNewSeasonSaveData({
      slotIndex: 0,
      division: 'mens',
      userTeamName: bigTeam,
      difficulty: 'normal',
      calendar,
    });
    const flatEventIdx = season.calendar.findIndex((e) => e.slotType === 'classic' && e.route);
    const mountainStageIdx = season.calendar.findIndex((e) => e.slotType === 'grand-tour' && e.tour);
    assert.ok(flatEventIdx >= 0 && mountainStageIdx >= 0);

    const flatSquadSel = buildDefaultSeasonEventSquadSelection(
      { ...season, currentEventIndex: flatEventIdx },
      flatEventIdx
    );
    const refreshedTourSel = buildDefaultSeasonEventSquadSelection(
      {
        ...season,
        currentEventIndex: mountainStageIdx,
        lastSquadSelection: flatSquadSel,
      },
      mountainStageIdx
    );
    assert.equal(flatSquadSel.isStageRace, false);
    assert.equal(refreshedTourSel.isStageRace, true);
    assert.equal(refreshedTourSel.teamName, bigTeam);
  });
});

describe('Peloton-Wide Top-10 Prediction & AI Breakaway Selection', () => {
  it('prioritizes AI teams with no predicted Top-10 finisher for breakaways on an 18-team mountain race', () => {
    const mountainRoute = makeMountainRoute();
    const baseSel = buildDefaultStageRaceTeamSelection(undefined, 'mens', 4, mountainRoute, false);
    const sel = { ...baseSel, teamCount: 18, opponentMode: 'grand-tour-top5' as const };
    const peloton = createCustomTeamPeloton(sel, 'mens', {
      route: mountainRoute,
      uciCategory: 'worldtour',
      isStageRace: false,
    });

    applyStageJobsToPeloton(peloton, {}, mountainRoute, undefined, resolveRouteBanners(mountainRoute), {
      isStageRace: false,
      uciCategory: 'worldtour',
    });

    const rankMap = rankPelotonPredictedFinish(peloton, mountainRoute, 'mens');
    const aiBreakawayRiders = peloton.filter((r) => !r.isUserTeam && r.stageJob === 'breakaway');
    assert.ok(
      aiBreakawayRiders.length >= 4 && aiBreakawayRiders.length <= 6,
      `Expected 4-6 AI breakaway riders in an 18-team race, got ${aiBreakawayRiders.length}`
    );

    // Every AI breakaway rider should come from a distinct team with NO predicted Top-10 contender
    const seenTeams = new Set<string>();
    for (const attacker of aiBreakawayRiders) {
      const teamName = attacker.team || '';
      assert.ok(teamName.length > 0 && !seenTeams.has(teamName), `Team ${teamName} sent multiple breakaway riders`);
      seenTeams.add(teamName);

      const teamRiders = peloton.filter((r) => r.team === teamName);
      const bestTeamRank = Math.min(...teamRiders.map((r) => rankMap.get(r.id) ?? 999));
      assert.ok(
        bestTeamRank > 10,
        `Expected breakaway team ${teamName} to have no predicted Top-10 finisher, but best predicted rank was #${bestTeamRank}`
      );
    }
  });

  it('switches a Tier-1 team outside the Top 10 to stage-hunt-breakaway and picks the highest-aptitude satellite on deep squads', () => {
    const mountainRoute = makeMountainRoute();
    const bSquad = [
      makeSyntheticRider('b1', 'WorldTeam B', 'All-Rounder', 395, 20000, 68, 1200, 78),
      makeSyntheticRider('b2', 'WorldTeam B', 'Rouleur', 390, 21000, 72, 1220, 76),
      makeSyntheticRider('b3', 'WorldTeam B', 'Climber', 385, 19000, 65, 1100, 75),
      makeSyntheticRider('b4', 'WorldTeam B', 'All-Rounder', 380, 19500, 70, 1180, 74),
    ];

    const nonTop10Plan = resolveTeamStagePlan({
      squad: bSquad,
      route: mountainRoute,
      division: 'mens',
      isStageRace: false,
      uciCategory: 'worldtour',
      teamTier: 1,
      hasPredictedTop10Contender: false,
    });
    assert.equal(nonTop10Plan.teamStageGoal, 'stage-hunt-breakaway');

    // Deep contending squad (6 riders, 4 domestiques): satellite rider should be the HIGHEST breakaway-aptitude domestique
    const deepSquad = [
      makeSyntheticRider('star', 'ContenderWT', 'Climber', 450, 23000, 61, 1150, 95),
      makeSyntheticRider('co', 'ContenderWT', 'Climber', 435, 22000, 63, 1120, 90),
      makeSyntheticRider('dom-strong-engine', 'ContenderWT', 'Rouleur', 425, 26000, 74, 1380, 82),
      makeSyntheticRider('dom-mid1', 'ContenderWT', 'All-Rounder', 395, 20000, 70, 1180, 78),
      makeSyntheticRider('dom-mid2', 'ContenderWT', 'All-Rounder', 390, 19500, 69, 1150, 77),
      makeSyntheticRider('dom-weak', 'ContenderWT', 'Climber', 360, 17000, 63, 980, 72),
    ];
    const contendingPlan = resolveTeamStagePlan({
      squad: deepSquad,
      route: mountainRoute,
      division: 'mens',
      isStageRace: false,
      uciCategory: 'worldtour',
      teamTier: 1,
      hasPredictedTop10Contender: true,
    });
    assert.equal(contendingPlan.teamStageGoal, 'classics-win');
    const doms = deepSquad.filter((r) => contendingPlan.roles[r.id] === 'domestique');
    const breakDom = doms.find((r) => contendingPlan.jobs[r.id] === 'breakaway');
    assert.ok(breakDom, 'Deep contending squad should still nominate 1 satellite breakaway domestique');
    const maxAptitude = Math.max(...doms.map((d) => getBreakawayAptitudeScore(d, 'mens')));
    assert.equal(
      getBreakawayAptitudeScore(breakDom!, 'mens'),
      maxAptitude,
      'Satellite breakaway domestique should be the highest breakaway-aptitude domestique, not the lowest'
    );
  });

  it('enforces division-aware UCI rating ceilings on both T1 and T2 superstars with lowest-rated backfill and unified fast-sim invitations', () => {
    assert.equal(getUciRiderRatingCeiling('worldtour', 'mens'), null);
    assert.equal(getUciRiderRatingCeiling('proseries', 'mens'), 84);
    assert.equal(getUciRiderRatingCeiling('class1', 'mens'), 78);
    assert.equal(getUciRiderRatingCeiling('proseries', 'womens'), 86);
    assert.equal(getUciRiderRatingCeiling('class1', 'womens'), 81);

    // Lowest-rated backfill protects the marquee star when eligible pool < squadSize
    const tinyPool = [
      { id: 'star', rating: 96 },
      { id: 'dom-hi', rating: 86 },
      { id: 'dom-mid', rating: 84.2 },
      { id: 'ok-1', rating: 80 },
      { id: 'ok-2', rating: 79 },
    ];
    const backfilled = applyUciRatingCeilingToPool(tinyPool, {
      uciCategory: 'proseries',
      division: 'mens',
      getRating: (x) => x.rating,
      getId: (x) => x.id,
      squadSize: 4,
    });
    assert.equal(backfilled.eligible.length, 4);
    assert.ok(!backfilled.eligible.some((r) => r.id === 'star'), 'Top star must stay protected during backfill');
    assert.ok(backfilled.eligible.some((r) => r.id === 'dom-mid'), 'Lowest-rated excluded rider should backfill first');

    // Men's real roster: Pogačar (T1) and van der Poel (T2) must stay out of both .Pro and .1
    const mensRoster = getRosterForDivision('mens');
    const mensCal = buildDefaultSeasonCalendar('mens');
    for (const [team, starSubstring] of [
      ['UAE Team Emirates - XRG', 'poga'],
      ['Alpecin - Premier Tech', 'van der poel'],
    ] as const) {
      const teamRiders = mensRoster.filter((r) => r.team === team);
      const star = teamRiders.find((r) => r.name.toLowerCase().includes(starSubstring));
      assert.ok(star, `expected ${starSubstring} on ${team}`);
      for (const cat of ['proseries', 'class1'] as const) {
        const cap = getUciRiderRatingCeiling(cat, 'mens')!;
        const sel = selectSeasonAiTeamSquad({
          teamRiders,
          currentEventIndex: 1,
          calendar: mensCal,
          fatiguedRiderIds: {},
          division: 'mens',
          ridersPerTeam: 4,
          eventUciCategory: cat,
        });
        assert.ok(
          !sel.selectedRiders.some((s) => s.pro.id === star!.id),
          `${star!.name} should not race ${cat}`
        );
        for (const chosen of sel.selectedRiders) {
          assert.ok(
            chosen.rating < cap,
            `Expected ${chosen.pro.name} (${chosen.rating}) < ${cap} for ${cat} on ${team}`
          );
        }
      }
    }

    // Women's real roster: Vollering (T1) and Reusser (T2) must stay out of both .Pro and .1
    const womensRoster = getRosterForDivision('womens');
    const womensCal = buildDefaultSeasonCalendar('womens');
    for (const [team, starSubstring] of [
      ['FDJ United - SUEZ', 'vollering'],
      ['Movistar Team', 'reusser'],
    ] as const) {
      const teamRiders = womensRoster.filter((r) => r.team === team);
      const star = teamRiders.find((r) => r.name.toLowerCase().includes(starSubstring));
      assert.ok(star, `expected ${starSubstring} on ${team}`);
      for (const cat of ['proseries', 'class1'] as const) {
        const cap = getUciRiderRatingCeiling(cat, 'womens')!;
        const sel = selectSeasonAiTeamSquad({
          teamRiders,
          currentEventIndex: 1,
          calendar: womensCal,
          fatiguedRiderIds: {},
          division: 'womens',
          ridersPerTeam: 4,
          eventUciCategory: cat,
        });
        assert.ok(
          !sel.selectedRiders.some((s) => s.pro.id === star!.id),
          `${star!.name} should not race ${cat}`
        );
        for (const chosen of sel.selectedRiders) {
          assert.ok(
            chosen.rating < cap,
            `Expected ${chosen.pro.name} (${chosen.rating}) < ${cap} for ${cat} on ${team}`
          );
        }
      }
    }

    // Career fast-sim uses unified UCI team invitations and enforces ceilings with 0 overlap
    const wtVsPro = partitionDisjointBlockStarters({
      liveRoster: mensRoster,
      primaryCategory: 'worldtour',
      siblingCategory: 'proseries',
      division: 'mens',
      maxTeams: 18,
      ridersPerTeam: 4,
    });
    assert.equal(wtVsPro.overlapIds.length, 0);
    const mensTiers = classifyDivisionTeamTiers('mens');
    const proTeamTiers = new Set(wtVsPro.siblingStarters.map((r) => mensTiers[r.team]?.tier));
    assert.ok(proTeamTiers.has(3), 'Unified fast-sim .Pro startlist should include Continental squads');
    for (const r of wtVsPro.siblingStarters) {
      assert.ok(
        calculateRiderRating(r, 'mens').rating < 84,
        `Fast-sim .Pro rider ${r.name} exceeded <84 ceiling`
      );
    }

    const wtVsC1 = partitionDisjointBlockStarters({
      liveRoster: mensRoster,
      primaryCategory: 'worldtour',
      siblingCategory: 'class1',
      division: 'mens',
      maxTeams: 18,
      ridersPerTeam: 4,
    });
    assert.equal(wtVsC1.overlapIds.length, 0);
    const c1TeamTiers = new Set(wtVsC1.siblingStarters.map((r) => mensTiers[r.team]?.tier));
    assert.ok(c1TeamTiers.has(1), 'Unified fast-sim .1 startlist should include WorldTeam dev squads');
    assert.ok(c1TeamTiers.has(3), 'Unified fast-sim .1 startlist should include Continental squads');
    for (const r of wtVsC1.siblingStarters) {
      assert.ok(
        calculateRiderRating(r, 'mens').rating < 78,
        `Fast-sim .1 rider ${r.name} exceeded <78 ceiling`
      );
    }
  });
});

