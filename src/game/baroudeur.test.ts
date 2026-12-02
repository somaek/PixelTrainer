/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAROUDEUR_ARMING_GRACE_SECONDS,
  BAROUDEUR_OUTCOME_BANNER_SECONDS,
  BAROUDEUR_TRIGGER_SECONDS,
  createInitialBaroudeurSession,
  formatBaroudeurGapRate,
  stepBaroudeurSession,
} from './baroudeur.ts';
import { PelotonGroup, RiderState } from './types.ts';

function makeRider(
  id: string,
  distance: number,
  speed: number,
  overrides: Partial<RiderState> = {}
): RiderState {
  return {
    id,
    name: id,
    isPlayer: false,
    isRival: false,
    raceMode: 'team',
    team: 'Team A',
    teamRole: 'leader',
    teamColor: '#FFD700',
    accentColor: '#121824',
    jerseyColor: '#FFD700',
    helmetColor: '#121824',
    archetype: 'all-rounder',
    distance,
    speed,
    power: 300,
    targetPower: 300,
    cadence: 90,
    heartRate: 165,
    criticalPower: 320,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    maxSprintPower: 1100,
    weightKg: 68,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
    draftBenefit: 0,
    currentGradient: 0,
    posture: 'hoods',
    targetRole: 'pull',
    laneOffset: 0,
    isBonked: false,
    hasFinished: false,
    ...overrides,
  } as RiderState;
}

function makeGroup(
  id: string,
  name: string,
  riders: RiderState[],
  overrides: Partial<PelotonGroup> = {}
): PelotonGroup {
  const leadDistance = Math.max(...riders.map((r) => r.distance));
  const avgSpeed = riders.reduce((sum, r) => sum + r.speed, 0) / Math.max(1, riders.length);
  return {
    id,
    name,
    leaderId: riders[0]?.id ?? 'leader',
    riderIds: riders.map((r) => r.id),
    leadDistance,
    avgSpeed,
    harmony: 80,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    gapToLeaderSeconds: 0,
    ...overrides,
  };
}

test('Baroudeur arms after 15s off the front in solo or <=3 rider breakaway, honors flicker grace, and ignores 4+ rider groups, Group Rides, and neutralized rollouts', () => {
  const player = makeRider('player', 10300, 12.2, { isPlayer: true });
  const mate = makeRider('mate', 10299, 12.2);
  const rival1 = makeRider('rival1', 10298, 12.2, { team: 'Team B' });
  const rival2 = makeRider('rival2', 10297, 12.2, { team: 'Team C' });
  const chasers = [
    makeRider('c1', 10000, 11.5, { team: 'Team D' }),
    makeRider('c2', 9999, 11.5, { team: 'Team D' }),
    makeRider('c3', 9998, 11.5, { team: 'Team E' }),
    makeRider('c4', 9997, 11.5, { team: 'Team E' }),
  ];

  // 4-rider lead group does NOT arm Baroudeur
  const fourManRiders = [player, mate, rival1, rival2, ...chasers];
  const fourManGroups = [
    makeGroup('g1', 'Breakaway', [player, mate, rival1, rival2]),
    makeGroup('g2', 'Peloton', chasers, { gapToNextAheadSeconds: 25, gapToLeaderSeconds: 25 }),
  ];
  let s = createInitialBaroudeurSession();
  s = stepBaroudeurSession(s, {
    player,
    allRiders: fourManRiders,
    groups: fourManGroups,
    isNeutralized: false,
    simDtSeconds: 5,
  });
  assert.equal(s.phase, 'idle');
  assert.equal(s.visible, false);

  // 3-rider lead group arms cleanly and survives a brief 0.4s flicker (< 0.6s grace)
  const threeManRiders = [player, mate, rival1, ...chasers];
  const threeManGroups = [
    makeGroup('g1', 'Breakaway', [player, mate, rival1]),
    makeGroup('g2', 'Peloton', chasers, { gapToNextAheadSeconds: 25, gapToLeaderSeconds: 25 }),
  ];
  for (let i = 0; i < 10; i++) {
    s = stepBaroudeurSession(s, {
      player,
      allRiders: threeManRiders,
      groups: threeManGroups,
      isNeutralized: false,
      simDtSeconds: 1.0,
    });
  }
  assert.equal(s.phase, 'arming');
  assert.equal(s.visible, false);
  assert.equal(s.breakawayElapsedSec, 10);

  // Momentary 0.4s group flicker (< BAROUDEUR_ARMING_GRACE_SECONDS) preserves arming timer
  s = stepBaroudeurSession(s, {
    player,
    allRiders: fourManRiders,
    groups: fourManGroups,
    isNeutralized: false,
    simDtSeconds: BAROUDEUR_ARMING_GRACE_SECONDS - 0.2,
  });
  assert.equal(s.phase, 'arming');
  assert.equal(s.breakawayElapsedSec, 10);

  // 5 more seconds hits 15s threshold -> activates with Radio message (no wattage jitter)
  for (let i = 0; i < 5; i++) {
    s = stepBaroudeurSession(s, {
      player,
      allRiders: threeManRiders,
      groups: threeManGroups,
      isNeutralized: false,
      simDtSeconds: 1.0,
    });
  }
  assert.equal(s.phase, 'active');
  assert.equal(s.visible, true);
  assert.equal(s.justActivated, true);
  assert.equal(s.breakawayElapsedSec, BAROUDEUR_TRIGGER_SECONDS);
  assert.equal(s.breakGroupSize, 3);
  assert.ok(s.radioMessage && s.radioMessage.includes('BAROUDEUR'));
  assert.equal(/\d+W/.test(s.radioMessage ?? ''), false);

  // Neutralized rollout or Group Ride clears cleanly
  const clearedNeutral = stepBaroudeurSession(s, {
    player,
    allRiders: threeManRiders,
    groups: threeManGroups,
    isNeutralized: true,
    simDtSeconds: 0.5,
  });
  assert.equal(clearedNeutral.phase, 'idle');
  assert.equal(clearedNeutral.visible, false);

  const clearedGroupRide = stepBaroudeurSession(s, {
    player,
    allRiders: threeManRiders,
    groups: threeManGroups,
    isNeutralized: false,
    isGroupRide: true,
    simDtSeconds: 0.5,
  });
  assert.equal(clearedGroupRide.phase, 'idle');
  assert.equal(clearedGroupRide.visible, false);
});

test('Baroudeur stays terrain-invariant on climbs when Virtual Timing Mat gap is steady, and tracks growing/shrinking gaps over a 10-second rolling window', () => {
  // Hilly scenario: player slows to 5 m/s (18 km/h) on a steep climb while chasers are still
  // speeding along the flat approach at 12 m/s (43 km/h), yet timing-mat time gap stays steady at 30s.
  const player = makeRider('player', 15300, 5.0, {
    isPlayer: true,
    currentGradient: 0.09,
  });
  const chasers = [
    makeRider('c1', 15000, 12.0, { team: 'Team B' }),
    makeRider('c2', 14999, 12.0, { team: 'Team B' }),
    makeRider('c3', 14998, 12.0, { team: 'Team C' }),
  ];
  const riders = [player, ...chasers];

  const makeTimedGroups = (gapSec: number): PelotonGroup[] => [
    makeGroup('g1', 'Solo Break', [player], {
      gapToLeaderSeconds: 0,
      gapToNextAheadSeconds: 0,
    }),
    makeGroup('g2', 'Chase', chasers, {
      gapToLeaderSeconds: gapSec,
      gapToNextAheadSeconds: gapSec,
    }),
  ];

  let s = createInitialBaroudeurSession();
  // Arm for 15s at steady 30.0s timing-mat gap despite huge speed mismatch (5 m/s vs 12 m/s)
  for (let i = 0; i < 60; i++) {
    s = stepBaroudeurSession(s, {
      player,
      allRiders: riders,
      groups: makeTimedGroups(30.0),
      isNeutralized: false,
      simDtSeconds: 0.25,
    });
  }
  assert.equal(s.phase, 'active');
  assert.equal(s.direction, 'holding');
  assert.equal(s.gapSeconds, 30.0);
  assert.ok(Math.abs(s.indicatorPosition) < 0.05, `Expected centered indicator, got ${s.indicatorPosition}`);
  assert.equal(formatBaroudeurGapRate(s.gapRateSecPerMin), '0s/min');
  assert.equal(s.caughtEtaSec, null);
  assert.equal(s.statusHeadline, 'HOLDING THE GAP');

  // Now time gap grows steadily at +0.2 s/sec (+12 s/min) over 14 seconds -> growing!
  let currentGap = 30.0;
  for (let i = 0; i < 56; i++) {
    currentGap += 0.2 * 0.25;
    s = stepBaroudeurSession(s, {
      player,
      allRiders: riders,
      groups: makeTimedGroups(currentGap),
      isNeutralized: false,
      simDtSeconds: 0.25,
    });
  }
  assert.equal(s.direction, 'growing');
  assert.ok(
    s.gapRateSecPerMin > 10.5 && s.gapRateSecPerMin < 13.0,
    `Expected ~+12s/min, got ${s.gapRateSecPerMin}`
  );
  assert.ok(s.indicatorPosition > 0.5 && s.indicatorPosition <= 1.0);
  assert.equal(formatBaroudeurGapRate(s.gapRateSecPerMin), '+12s/min');
  assert.equal(s.caughtEtaSec, null);
  assert.equal(s.statusHeadline, 'EXTENDING THE LEAD');

  // Now time gap shrinks steadily at -0.2 s/sec (-12 s/min) over 16 seconds -> shrinking & finite catch ETA!
  for (let i = 0; i < 64; i++) {
    currentGap = Math.max(2.0, currentGap - 0.2 * 0.25);
    s = stepBaroudeurSession(s, {
      player,
      allRiders: riders,
      groups: makeTimedGroups(currentGap),
      isNeutralized: false,
      simDtSeconds: 0.25,
    });
  }
  assert.equal(s.direction, 'shrinking');
  assert.ok(
    s.gapRateSecPerMin < -10.5 && s.gapRateSecPerMin > -13.0,
    `Expected ~-12s/min, got ${s.gapRateSecPerMin}`
  );
  assert.ok(s.indicatorPosition < -0.5 && s.indicatorPosition >= -1.0);
  assert.equal(formatBaroudeurGapRate(s.gapRateSecPerMin), '-12s/min');
  assert.ok(s.caughtEtaSec !== null && s.caughtEtaSec > 0);
  // Gap is ~29.6s closing at 0.2 s/sec -> ETA ~148s (~2:28)
  assert.ok(
    s.caughtEtaSec! > 125 && s.caughtEtaSec! < 175,
    `Expected catch ETA around 148s, got ${s.caughtEtaSec}`
  );
  assert.ok(s.statusHeadline.startsWith('CAUGHT IN '));
  assert.equal(s.statusHeadline.includes('NEED'), false);

  // When chasers close within 1.5s, headline switches to urgent wheel warning
  s = stepBaroudeurSession(s, {
    player,
    allRiders: riders,
    groups: makeTimedGroups(1.2),
    isNeutralized: false,
    simDtSeconds: 0.25,
  });
  assert.equal(s.direction, 'shrinking');
  assert.equal(s.statusHeadline, 'CHASERS ON YOUR WHEEL!');
});

test('Baroudeur resolves cleanly to Won (post-finish banner), Caught, and Joined outcomes with radio messages', () => {
  const buildActiveSolo = () => {
    const player = makeRider('player', 20200, 12.5, { isPlayer: true });
    const chasers = Array.from({ length: 8 }, (_, idx) =>
      makeRider(`c${idx}`, 20000 - idx * 0.6, 12.0, { team: 'Team B' })
    );
    const riders = [player, ...chasers];
    const groups = [
      makeGroup('g1', 'Solo Break', [player]),
      makeGroup('g2', 'Peloton', chasers, { gapToNextAheadSeconds: 18, gapToLeaderSeconds: 18 }),
    ];
    let s = createInitialBaroudeurSession();
    for (let i = 0; i < 15; i++) {
      s = stepBaroudeurSession(s, {
        player,
        allRiders: riders,
        groups,
        isNeutralized: false,
        simDtSeconds: 1.0,
      });
    }
    assert.equal(s.phase, 'active');
    return { s, player, chasers, riders, groups };
  };

  // 1) WON outcome: crossing finish line while active shows 4.5s victory banner & radio note
  {
    const { s, player, riders, groups } = buildActiveSolo();
    player.hasFinished = true;
    const won = stepBaroudeurSession(s, {
      player,
      allRiders: riders,
      groups,
      isNeutralized: false,
      simDtSeconds: 0.1,
      realDtSeconds: 0.1,
    });
    assert.equal(won.phase, 'outcome');
    assert.equal(won.visible, true);
    assert.equal(won.outcome, 'won');
    assert.equal(won.justResolved, true);
    assert.ok(won.outcomeHeadline.includes('VICTORY'));
    assert.ok(won.radioMessage && won.radioMessage.includes('VICTORY'));

    // Stays visible during real-time countdown even though player.hasFinished is true!
    const midBanner = stepBaroudeurSession(won, {
      player,
      allRiders: riders,
      groups,
      isNeutralized: false,
      simDtSeconds: 8.0,
      realDtSeconds: 2.0,
    });
    assert.equal(midBanner.phase, 'outcome');
    assert.equal(midBanner.visible, true);

    // Clears after full 4.5s real-world banner countdown
    const doneBanner = stepBaroudeurSession(midBanner, {
      player,
      allRiders: riders,
      groups,
      isNeutralized: false,
      simDtSeconds: 8.0,
      realDtSeconds: BAROUDEUR_OUTCOME_BANNER_SECONDS,
    });
    assert.equal(doneBanner.phase, 'idle');
    assert.equal(doneBanner.visible, false);
  }

  // 2) CAUGHT outcome: peloton sweeps up the breakaway (merged into 1 pack)
  {
    const { s, player, chasers, riders } = buildActiveSolo();
    chasers.forEach((c) => {
      c.distance = player.distance;
    });
    const mergedGroups = [makeGroup('g1', 'Peloton', [player, ...chasers])];
    const caught = stepBaroudeurSession(s, {
      player,
      allRiders: riders,
      groups: mergedGroups,
      isNeutralized: false,
      simDtSeconds: 0.2,
    });
    assert.equal(caught.phase, 'outcome');
    assert.equal(caught.outcome, 'caught');
    assert.equal(caught.justResolved, true);
    assert.ok(caught.outcomeHeadline.includes('CAUGHT'));
    assert.ok(caught.radioMessage && caught.radioMessage.includes('BAROUDEUR OVER'));
  }

  // 3) JOINED outcome: 3 bridging riders join player in Group 1 (4 riders total) while peloton remains behind
  {
    const { s, player, chasers } = buildActiveSolo();
    const bridgers = [
      makeRider('b1', player.distance - 0.5, 12.6, { team: 'Team C' }),
      makeRider('b2', player.distance - 1.0, 12.6, { team: 'Team D' }),
      makeRider('b3', player.distance - 1.5, 12.6, { team: 'Team E' }),
    ];
    const expandedRiders = [player, ...bridgers, ...chasers];
    const expandedGroups = [
      makeGroup('g1', 'Breakaway', [player, ...bridgers]),
      makeGroup('g2', 'Peloton', chasers, { gapToNextAheadSeconds: 20, gapToLeaderSeconds: 20 }),
    ];
    const joined = stepBaroudeurSession(s, {
      player,
      allRiders: expandedRiders,
      groups: expandedGroups,
      isNeutralized: false,
      simDtSeconds: 0.2,
    });
    assert.equal(joined.phase, 'outcome');
    assert.equal(joined.outcome, 'joined');
    assert.equal(joined.justResolved, true);
    assert.ok(joined.outcomeHeadline.includes('EXPANDED'));
    assert.ok(joined.radioMessage && joined.radioMessage.includes('REINFORCED'));
  }
});
