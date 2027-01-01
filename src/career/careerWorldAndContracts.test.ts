/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCareerRiderRating,
  getEffectiveCda,
} from './careerProgression.ts';
import {
  classifyTeamTiers,
  createNewCareer,
  getStandingRoleTier,
  materializeWorldRoster,
  TEAM_TIER_AERO_BONUS,
  type CareerOriginTier,
  type CareerSeasonSummary,
} from './careerState.ts';
import { runOffSeasonWorldTick } from './worldEvolution.ts';
import {
  acceptContractOffer,
  buildContractWindowSummary,
  generateOffSeasonOffers,
  ROLE_TRUST_FLOOR,
} from './contractEngine.ts';
import { PRO_ROSTER } from '../game/rosterData.ts';
import { WOMENS_PRO_ROSTER } from '../game/womensRosterData.ts';

function meanRating(roster: ReadonlyArray<{ rating?: number }>): number {
  if (roster.length === 0) return 0;
  const sum = roster.reduce((acc, r) => acc + (r.rating ?? 0), 0);
  return Number((sum / roster.length).toFixed(2));
}

test('getStandingRoleTier maps DS Trust bands accurately', () => {
  assert.equal(getStandingRoleTier(0), 'domestique');
  assert.equal(getStandingRoleTier(39), 'domestique');
  assert.equal(getStandingRoleTier(40), 'secondary-leader');
  assert.equal(getStandingRoleTier(69), 'secondary-leader');
  assert.equal(getStandingRoleTier(70), 'leader');
  assert.equal(getStandingRoleTier(100), 'leader');
});

test('createNewCareer across all 3 origins for Men and Women hits target rating, trust, and team aero bands', () => {
  const cases: Array<{
    division: 'men' | 'women';
    originTier: CareerOriginTier;
    baseRoster: typeof PRO_ROSTER;
    heightCm: number;
    weightKg: number;
    minRating: number;
    maxRating: number;
    expectedTrust: number;
    expectedTier: 1 | 2 | 3;
  }> = [
    {
      division: 'men',
      originTier: 'continental_neopro',
      baseRoster: PRO_ROSTER,
      heightCm: 178,
      weightKg: 68,
      minRating: 66.0,
      maxRating: 69.0,
      expectedTrust: 15,
      expectedTier: 3,
    },
    {
      division: 'men',
      originTier: 'worldtour_prospect',
      baseRoster: PRO_ROSTER,
      heightCm: 180,
      weightKg: 70,
      minRating: 73.0,
      maxRating: 76.0,
      expectedTrust: 35,
      expectedTier: 2,
    },
    {
      division: 'men',
      originTier: 'established_pro',
      baseRoster: PRO_ROSTER,
      heightCm: 176,
      weightKg: 65,
      minRating: 80.0,
      maxRating: 82.5,
      expectedTrust: 60,
      expectedTier: 2,
    },
    {
      division: 'women',
      originTier: 'continental_neopro',
      baseRoster: WOMENS_PRO_ROSTER,
      heightCm: 168,
      weightKg: 58,
      minRating: 64.0,
      maxRating: 68.0,
      expectedTrust: 15,
      expectedTier: 3,
    },
    {
      division: 'women',
      originTier: 'worldtour_prospect',
      baseRoster: WOMENS_PRO_ROSTER,
      heightCm: 167,
      weightKg: 56,
      minRating: 73.0,
      maxRating: 76.0,
      expectedTrust: 35,
      expectedTier: 2,
    },
    {
      division: 'women',
      originTier: 'established_pro',
      baseRoster: WOMENS_PRO_ROSTER,
      heightCm: 170,
      weightKg: 59,
      minRating: 80.0,
      maxRating: 82.5,
      expectedTrust: 60,
      expectedTier: 2,
    },
  ];

  for (const c of cases) {
    const career = createNewCareer({
      slotId: `${c.division}-${c.originTier}`,
      division: c.division,
      playerName: 'Test Rider',
      nationality: 'USA',
      phenotype: 'All-Rounder',
      originTier: c.originTier,
      heightCm: c.heightCm,
      weightKg: c.weightKg,
      baseRoster: c.baseRoster,
      startYear: 2026,
    });

    const rating = computeCareerRiderRating(career.playerStats).rating;
    assert.ok(
      rating >= c.minRating && rating <= c.maxRating,
      `${c.division} ${c.originTier}: expected rating in [${c.minRating}, ${c.maxRating}], got ${rating}`
    );
    assert.equal(career.dsTrust, c.expectedTrust);
    assert.equal(career.currentTeamTier, c.expectedTier);
    assert.equal(career.playerStats.teamAeroBonus, TEAM_TIER_AERO_BONUS[c.expectedTier]);
    assert.equal(career.retired, false);
    assert.equal(career.hallOfFameEligible, false);

    // Materialized roster includes player with effective CdA
    const mat = materializeWorldRoster(c.baseRoster, career.worldRosterOverlay, career);
    const playerDef = mat.find((r) => r.id === career.playerRiderId);
    assert.ok(playerDef);
    assert.equal(playerDef.cda, getEffectiveCda(career.playerStats));
    assert.equal(playerDef.rating, rating);
  }
});

test('5-season runOffSeasonWorldTick on Men and Women rosters keeps headcount constant, retires 37+, protects player, and keeps overlay compact', () => {
  const divisions = [
    { label: 'Men', div: 'men' as const, base: PRO_ROSTER, seed: 202601 },
    { label: 'Women', div: 'women' as const, base: WOMENS_PRO_ROSTER, seed: 202602 },
  ];

  for (const d of divisions) {
    const career = createNewCareer({
      slotId: `evo-${d.div}`,
      division: d.div,
      playerName: 'Evolution Tester',
      nationality: 'BEL',
      phenotype: 'Puncheur',
      originTier: 'continental_neopro',
      heightCm: d.div === 'men' ? 178 : 168,
      weightKg: d.div === 'men' ? 68 : 58,
      baseRoster: d.base,
      startYear: 2026,
    });

    const startCount = d.base.length;
    const startMean = meanRating(d.base);
    let overlay = career.worldRosterOverlay;

    assert.equal(
      Object.keys(overlay.deltas).length,
      0,
      `${d.label} should start with empty overlay deltas synced directly to the base database`
    );
    assert.equal(overlay.regens.length, 0);

    let totalRetired = 0;
    let totalRegens = 0;
    let totalTransfers = 0;

    // Seed determinism check on Season 1
    const detA = runOffSeasonWorldTick(d.base, overlay, career.playerRiderId, 2027, d.seed + 1);
    const detB = runOffSeasonWorldTick(d.base, overlay, career.playerRiderId, 2027, d.seed + 1);
    assert.deepEqual(detA, detB);

    for (let y = 1; y <= 5; y++) {
      const nextYear = 2026 + y;
      const tick = runOffSeasonWorldTick(
        d.base,
        overlay,
        career.playerRiderId,
        nextYear,
        d.seed + y * 17
      );
      overlay = tick.nextOverlay;
      totalRetired += tick.news.retired.length;
      totalRegens += tick.news.regens.length;
      totalTransfers += tick.news.transfers.length;

      assert.equal(
        tick.news.retired.length,
        tick.news.regens.length,
        `${d.label} Y${y}: must replace retirements 1-for-1`
      );
      assert.ok(
        tick.news.transfers.length >= 10 && tick.news.transfers.length <= 15,
        `${d.label} Y${y}: expected 10-15 transfers, got ${tick.news.transfers.length}`
      );
      assert.ok(
        !tick.news.retired.some((r) => r.id === career.playerRiderId),
        'player must never be retired by AI tick'
      );
      assert.ok(
        !tick.news.transfers.some((t) => t.id === career.playerRiderId),
        'player must never be transferred by AI tick'
      );

      const liveAiOnly = materializeWorldRoster(d.base, overlay);
      assert.equal(
        liveAiOnly.length,
        startCount,
        `${d.label} Y${y}: active AI count drifted from ${startCount} to ${liveAiOnly.length}`
      );

      const maxAge = Math.max(...liveAiOnly.map((r) => r.age));
      assert.ok(
        maxAge <= 36,
        `${d.label} Y${y}: expected no AI rider active past age 36 (37+ must retire), got ${maxAge}`
      );
    }

    const endRoster = materializeWorldRoster(d.base, overlay);
    const endMean = meanRating(endRoster);
    const baseBytes = Buffer.byteLength(JSON.stringify(d.base), 'utf8');
    const overlayBytes = Buffer.byteLength(JSON.stringify(overlay), 'utf8');

    console.log(
      `\n[5-Season World Evolution — ${d.label}] Active=${startCount}->${endRoster.length} | Retired/Regens=${totalRetired}/${totalRegens} | Transfers=${totalTransfers} | MeanRating=${startMean}->${endMean} | Overlay=${overlayBytes}B vs Base=${baseBytes}B (${((overlayBytes / baseBytes) * 100).toFixed(1)}%)`
    );

    assert.equal(endRoster.length, startCount);
    assert.ok(
      totalRetired > 0 && totalRetired === totalRegens,
      `${d.label}: expected natural retirements and 1-for-1 regens, got ${totalRetired}/${totalRegens}`
    );
    assert.ok(
      Math.abs(endMean - startMean) <= 1.2,
      `${d.label}: mean rating drifted too far (${startMean} -> ${endMean})`
    );
    assert.ok(
      overlayBytes < baseBytes * 0.55,
      `${d.label}: overlay JSON (${overlayBytes}B) should stay compact vs base (${baseBytes}B)`
    );
  }
});

test('generateOffSeasonOffers frames the 3-way cycling dilemma and acceptContractOffer applies Tier 1 aero bonus & jersey expiry', () => {
  const tierMap = classifyTeamTiers(PRO_ROSTER);
  const tier3Team = Object.entries(tierMap).find(([, info]) => info.tier === 3)?.[0];
  assert.ok(tier3Team);

  let career = createNewCareer({
    slotId: 'contract-test',
    division: 'men',
    playerName: 'Breakout Prospect',
    nationality: 'FRA',
    phenotype: 'Climber',
    originTier: 'continental_neopro',
    heightCm: 176,
    weightKg: 64,
    baseRoster: PRO_ROSTER,
    startingTeam: tier3Team,
    startYear: 2026,
  });

  // Simulate a breakout Season 1 where the player jumps to ~79 rating, wins races, earns a 2026 jersey
  career = {
    ...career,
    dsTrust: 52,
    reputation: 50,
    activeJerseys: [
      {
        type: 'national',
        nationality: 'FRA',
        earnedSeasonYear: 2026,
        expiresAfterSeasonYear: 2026, // expires entering 2027
      },
      {
        type: 'world',
        nationality: 'FRA',
        earnedSeasonYear: 2026,
        expiresAfterSeasonYear: 2027, // remains active through 2027
      },
    ],
    playerStats: {
      ...career.playerStats,
      criticalPower: 405,
      wPrimeJoules: 20500,
      personalCda: 0.280,
    },
    playerFatigue: 68,
  };

  const endRating = computeCareerRiderRating(career.playerStats).rating;
  const tick = runOffSeasonWorldTick(
    PRO_ROSTER,
    career.worldRosterOverlay,
    career.playerRiderId,
    2027,
    9991
  );
  const nextRoster = materializeWorldRoster(PRO_ROSTER, tick.nextOverlay, career);

  const summary: CareerSeasonSummary = {
    seasonYear: 2026,
    team: career.currentTeam,
    teamTier: career.currentTeamTier,
    endRating,
    uciPoints: 480,
    wins: 3,
    podiums: 6,
    jerseyWins: ['national'],
    endDsTrust: career.dsTrust,
    endReputation: career.reputation,
  };

  const offers = generateOffSeasonOffers(career, nextRoster, summary, 4242);

  console.log(`\n[Sample Off-Season Contract Slate — S1 Tier 3 Breakout (${career.currentTeam}, rating ${endRating})]`);
  for (const o of offers) {
    console.log(
      `  • [${o.offerType}] ${o.team} (Tier ${o.teamTier}, aero -${o.aeroBonus.toFixed(3)} m²) | Role: ${o.promisedRole} | StartTrust: ${o.startingDsTrust} | ${o.years}yr — "${o.pitch}"`
    );
  }

  assert.ok(offers.length >= 3 && offers.length <= 5, `expected 3-5 offers, got ${offers.length}`);
  const uniqueTeams = new Set(offers.map((o) => o.team));
  assert.equal(uniqueTeams.size, offers.length, 'offers must be from unique teams');

  for (const o of offers) {
    assert.ok(
      o.startingDsTrust >= ROLE_TRUST_FLOOR[o.promisedRole],
      `offer ${o.id} (${o.promisedRole}) startingDsTrust ${o.startingDsTrust} < floor ${ROLE_TRUST_FLOOR[o.promisedRole]}`
    );
  }

  const resignOffer = offers.find((o) => o.offerType === 'resign');
  const stepUpOffer = offers.find((o) => o.offerType === 'step-up');
  const leaderOffer = offers.find((o) => o.offerType === 'roster-gap-leader');

  assert.ok(resignOffer, 'expected resign offer');
  assert.equal(resignOffer.team, career.currentTeam);
  assert.equal(
    resignOffer.startingDsTrust,
    Math.min(100, Math.max(career.dsTrust + 5, ROLE_TRUST_FLOOR[resignOffer.promisedRole]))
  );

  assert.ok(stepUpOffer, 'expected step-up offer for breakout rider');
  assert.equal(stepUpOffer.teamTier, 1);
  assert.equal(stepUpOffer.aeroBonus, 0.008);
  assert.ok(stepUpOffer.startingDsTrust >= ROLE_TRUST_FLOOR[stepUpOffer.promisedRole]);

  assert.ok(leaderOffer, 'expected roster-gap-leader offer');
  assert.ok(leaderOffer.startingDsTrust >= ROLE_TRUST_FLOOR[leaderOffer.promisedRole]);
  assert.ok(
    leaderOffer.promisedRole === 'leader' || leaderOffer.promisedRole === 'secondary-leader'
  );

  // Accept the Tier 1 step-up offer and verify immediate CdA improvement + state transition
  const beforeCda = getEffectiveCda(career.playerStats);
  const nextCareer = acceptContractOffer(career, stepUpOffer, 2027, tick.nextOverlay);
  const afterCda = getEffectiveCda(nextCareer.playerStats);

  assert.equal(nextCareer.seasonYear, 2027);
  assert.equal(nextCareer.age, career.age + 1);
  assert.equal(nextCareer.currentTeam, stepUpOffer.team);
  assert.equal(nextCareer.currentTeamTier, 1);
  assert.equal(nextCareer.playerStats.teamAeroBonus, 0.008);
  assert.equal(afterCda, Number((beforeCda - 0.008).toFixed(4)));
  assert.equal(nextCareer.playerFatigue, 0);
  assert.equal(nextCareer.pendingContractOffers, null);
  assert.equal(nextCareer.activeJerseys.length, 1);
  assert.equal(nextCareer.activeJerseys[0].type, 'world');

  // Original career remains untouched
  assert.equal(career.seasonYear, 2026);
  assert.equal(career.currentTeam, tier3Team);
  assert.equal(career.playerStats.teamAeroBonus, 0);
});

test('buildContractWindowSummary and static off-season preserve exact AI database while advancing player', () => {
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Static World Tester',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 180,
    weightKg: 70,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const summary: CareerSeasonSummary = {
    seasonYear: 2026,
    team: career.currentTeam,
    teamTier: career.currentTeamTier,
    endRating: computeCareerRiderRating(career.playerStats).rating,
    uciPoints: 320,
    wins: 2,
    podiums: 4,
    jerseyWins: [],
    endDsTrust: career.dsTrust,
    endReputation: career.reputation,
  };

  const syncedOverlay = { seasonYear: 2026, deltas: {}, regens: [] };
  const roster = materializeWorldRoster(PRO_ROSTER, syncedOverlay, career);
  const offers = generateOffSeasonOffers(career, roster, summary, 2027 * 7919);
  assert.ok(offers.length > 0);

  const windowNews = buildContractWindowSummary(2027, summary, offers);
  assert.equal(windowNews.mode, 'contracts-only');
  assert.equal(windowNews.seasonYear, 2027);
  assert.equal(windowNews.offerCount, offers.length);
  assert.equal(windowNews.retiredCount, 0);
  assert.equal(windowNews.regensCount, 0);
  assert.equal(windowNews.transfersCount, 0);

  const chosen = offers.find((o) => o.team !== career.currentTeam) ?? offers[0];
  const nextCareer = acceptContractOffer(career, chosen, 2027, {
    seasonYear: 2027,
    deltas: {},
    regens: [],
  });
  assert.equal(nextCareer.age, career.age + 1);
  assert.equal(nextCareer.currentTeam, chosen.team);

  const nextRoster = materializeWorldRoster(
    PRO_ROSTER,
    nextCareer.worldRosterOverlay,
    nextCareer
  );
  assert.equal(nextRoster.length, PRO_ROSTER.length + 1);
  for (const base of PRO_ROSTER) {
    const live = nextRoster.find((r) => r.id === base.id);
    assert.ok(live, `Missing base rider ${base.id}`);
    assert.equal(live.team, base.team);
    assert.equal(live.age, base.age);
    assert.equal(live.criticalPower, base.criticalPower);
    assert.equal(live.wPrimeJoules, base.wPrimeJoules);
  }
});
