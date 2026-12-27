/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReversedCourseRoute,
  canContinueForwardOnCourse,
  clampCooldownErgWatts,
  cycleTeamBusCameraPreset,
  estimateStationaryRollerSpeedMps,
  formatCooldownTimer,
  repositionRidersForWorkoutTurnaround,
  resolveDefaultTeamBusErgWatts,
  shouldAutoReverseUnfinishedWorkout,
} from './cooldownMode.ts';
import type { CourseRoute } from './types.ts';

function createSampleRoute(): CourseRoute {
  return {
    id: 'test-mountain-stage',
    name: 'Col du Galibier',
    description: 'Test alpine route',
    totalDistanceKm: 10,
    totalAscentMeters: 300,
    maxGradient: 0.08,
    startLocation: 'Valley',
    finishLocation: 'Summit',
    startCoord: { lat: 45.0, lon: 6.0 },
    finishCoord: { lat: 45.1, lon: 6.1 },
    sectors: [
      {
        id: 'sec-1',
        startKm: 0,
        endKm: 4,
        avgGradient: 0.02,
        maxGradient: 0.03,
        roadType: 'tarmac',
        name: 'False Flat',
        description: 'Valley lead-in',
      },
      {
        id: 'sec-2',
        startKm: 4,
        endKm: 7,
        avgGradient: 0.08,
        maxGradient: 0.1,
        roadType: 'tarmac',
        name: 'Steep Climb',
        description: 'Main alpine climb',
      },
      {
        id: 'sec-3',
        startKm: 7,
        endKm: 10,
        avgGradient: -0.04,
        maxGradient: -0.02,
        roadType: 'cobbles',
        name: 'Fast Descent',
        description: 'Cobbled descent',
      },
    ],
    geoPoints: [
      [45.0, 6.0],
      [45.05, 6.05],
      [45.1, 6.1],
    ],
    gpxTrackPoints: [
      { lat: 45.0, lon: 6.0, ele: 1200, cumulativeDistanceMeters: 0 },
      { lat: 45.05, lon: 6.05, ele: 1450, cumulativeDistanceMeters: 5000 },
      { lat: 45.1, lon: 6.1, ele: 1620, cumulativeDistanceMeters: 10000 },
    ],
    urbanZones: [{ startM: 1000, endM: 2500, density: 'town', name: 'Start Village' }],
    banners: [
      { id: 'kom-1', name: 'Summit KOM', distanceKm: 7, type: 'kom', category: 'cat1' },
    ],
    feedStationsKm: [5],
  };
}

describe('cooldownMode helpers', () => {
  it('computes 45% CP default Team Bus ERG watts with clamping', () => {
    assert.equal(resolveDefaultTeamBusErgWatts(300), 135);
    assert.equal(resolveDefaultTeamBusErgWatts(200), 90);
    assert.equal(resolveDefaultTeamBusErgWatts(60), 40);
    assert.equal(clampCooldownErgWatts(750), 600);
    assert.equal(clampCooldownErgWatts(10), 40);
  });

  it('determines continue-forward availability based on 500m threshold', () => {
    assert.equal(canContinueForwardOnCourse(501), true);
    assert.equal(canContinueForwardOnCourse(500), false);
    assert.equal(canContinueForwardOnCourse(0), false);
  });

  it('estimates smooth virtual roller speed from wattage', () => {
    assert.equal(estimateStationaryRollerSpeedMps(0), 0);
    const v120 = estimateStationaryRollerSpeedMps(120, 72);
    const v250 = estimateStationaryRollerSpeedMps(250, 72);
    assert.ok(v120 > 6.5 && v120 < 9.5, `Expected realistic 120W flat speed, got ${v120}`);
    assert.ok(v250 > v120 && v250 < 12.5, `Expected higher 250W speed, got ${v250}`);
  });

  it('cycles through all three Team Bus camera presets cleanly', () => {
    assert.equal(cycleTeamBusCameraPreset('bus-awning'), 'rider-side');
    assert.equal(cycleTeamBusCameraPreset('rider-side'), 'paddock-wide');
    assert.equal(cycleTeamBusCameraPreset('paddock-wide'), 'bus-awning');
  });

  it('formats cooldown elapsed timers accurately', () => {
    assert.equal(formatCooldownTimer(0), '00:00');
    assert.equal(formatCooldownTimer(65), '01:05');
    assert.equal(formatCooldownTimer(3661), '1:01:01');
  });

  it('reverses full course sectors, negates gradients, mirrors geoPoints & urbanZones, and strips banners', () => {
    const orig = createSampleRoute();
    const rev = buildReversedCourseRoute(orig);

    assert.equal(rev.totalDistanceKm, 10);
    assert.equal(rev.name, 'Col du Galibier (Reverse)');
    assert.equal(rev.startLocation, 'Summit');
    assert.equal(rev.finishLocation, 'Valley');
    assert.deepEqual(rev.banners, []);
    assert.deepEqual(rev.feedStationsKm, []);

    assert.equal(rev.sectors.length, 3);
    // Original 7..10km (-4% cobbles) -> Reversed 0..3km (+4% cobbles)
    assert.equal(rev.sectors[0].startKm, 0);
    assert.equal(rev.sectors[0].endKm, 3);
    assert.equal(rev.sectors[0].avgGradient, 0.04);
    assert.equal(rev.sectors[0].roadType, 'cobbles');

    // Original 4..7km (+8%) -> Reversed 3..6km (-8%)
    assert.equal(rev.sectors[1].startKm, 3);
    assert.equal(rev.sectors[1].endKm, 6);
    assert.equal(rev.sectors[1].avgGradient, -0.08);

    // Original 0..4km (+2%) -> Reversed 6..10km (-2%)
    assert.equal(rev.sectors[2].startKm, 6);
    assert.equal(rev.sectors[2].endKm, 10);
    assert.equal(rev.sectors[2].avgGradient, -0.02);

    // GeoPoints reversed
    assert.deepEqual(rev.geoPoints, [
      [45.1, 6.1],
      [45.05, 6.05],
      [45.0, 6.0],
    ]);

    // GPX track points mirrored cleanly
    assert.equal(rev.gpxTrackPoints?.length, 3);
    assert.equal(rev.gpxTrackPoints?.[0].cumulativeDistanceMeters, 0);
    assert.equal(rev.gpxTrackPoints?.[0].ele, 1620);
    assert.equal(rev.gpxTrackPoints?.[2].cumulativeDistanceMeters, 10000);
    assert.equal(rev.gpxTrackPoints?.[2].ele, 1200);

    // UrbanZone 1000..2500m -> 7500..9000m
    assert.equal(rev.urbanZones?.length, 1);
    assert.equal(rev.urbanZones?.[0].startM, 7500);
    assert.equal(rev.urbanZones?.[0].endM, 9000);
  });

  it('reverses from a mid-course turnaround distance for training rides', () => {
    const orig = createSampleRoute();
    const rev = buildReversedCourseRoute(orig, 5500); // 5.5 km into a 10 km route

    assert.equal(rev.totalDistanceKm, 5.5);
    assert.equal(rev.sectors.length, 2);
    // Original 4..5.5km (+8%) -> Reversed 0..1.5km (-8%)
    assert.equal(rev.sectors[0].startKm, 0);
    assert.equal(rev.sectors[0].endKm, 1.5);
    assert.equal(rev.sectors[0].avgGradient, -0.08);
    // Original 0..4km (+2%) -> Reversed 1.5..5.5km (-2%)
    assert.equal(rev.sectors[1].startKm, 1.5);
    assert.equal(rev.sectors[1].endKm, 5.5);
    assert.equal(rev.sectors[1].avgGradient, -0.02);
  });

  it('alternates route IDs and names cleanly across consecutive workout turnarounds', () => {
    const orig = createSampleRoute();
    const rev1 = buildReversedCourseRoute(orig, 10000);
    const rev2 = buildReversedCourseRoute(rev1, 10000);

    assert.equal(rev1.id, 'test-mountain-stage-rev-10000');
    assert.equal(rev1.name, 'Col du Galibier (Reverse)');
    assert.equal(rev2.id, 'test-mountain-stage-fwd-10000');
    assert.equal(rev2.name, 'Col du Galibier');
    assert.notEqual(rev1.id, rev2.id);
    assert.equal(rev2.sectors[0].avgGradient, 0.02);
  });

  it('decides course-end auto-reverse only when an active training workout is still unfinished', () => {
    // Unfinished structured workout -> reverse
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'none',
        sessionKind: 'training',
        hasStructuredWorkout: true,
        workoutSampleIsComplete: false,
        workoutCompletedTriggered: false,
      }),
      true
    );

    // Completed structured workout -> do not reverse
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'none',
        sessionKind: 'training',
        hasStructuredWorkout: true,
        workoutSampleIsComplete: true,
        workoutCompletedTriggered: true,
      }),
      false
    );

    // Timed non-structured training (Z2 / Chaingang) unfinished vs finished
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'none',
        sessionKind: 'training',
        hasStructuredWorkout: false,
        workoutCompletedTriggered: false,
        trackerActiveSeconds: 1200,
        trackerTargetDurationSec: 2700,
      }),
      true
    );
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'none',
        sessionKind: 'training',
        hasStructuredWorkout: false,
        workoutCompletedTriggered: false,
        trackerActiveSeconds: 2700,
        trackerTargetDurationSec: 2700,
      }),
      false
    );

    // Races, recon (no targetDurationSec), or active cooldown -> do not auto-reverse here
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'none',
        sessionKind: 'race',
        hasStructuredWorkout: false,
        workoutCompletedTriggered: false,
      }),
      false
    );
    assert.equal(
      shouldAutoReverseUnfinishedWorkout({
        cooldownPhase: 'active',
        sessionKind: 'training',
        hasStructuredWorkout: true,
        workoutSampleIsComplete: false,
        workoutCompletedTriggered: false,
      }),
      false
    );
  });

  it('repositions player and escort teammates cleanly on workout turnaround without leaving finished flags', () => {
    const riders = [
      {
        isPlayer: true,
        distance: 10002,
        hasFinished: true,
        finishTime: 900,
        finishRank: 1,
        finishDeltaText: 'Finished',
      },
      {
        isPlayer: false,
        distance: 10004,
        hasFinished: true,
        finishTime: 899,
        finishRank: 2,
        finishDeltaText: 'Finished',
      },
      {
        isPlayer: false,
        distance: 9998,
        hasFinished: false,
        finishTime: undefined,
        finishRank: undefined,
        finishDeltaText: undefined,
      },
    ];

    const addedM = repositionRidersForWorkoutTurnaround(riders, 10002, 10000);
    assert.equal(addedM, 10000);
    assert.equal(riders[0].distance, 2);
    assert.equal(riders[0].hasFinished, false);
    assert.equal(riders[0].finishTime, undefined);
    assert.equal(riders[1].distance, 4);
    assert.equal(riders[1].hasFinished, false);
    assert.equal(riders[2].distance, 1);
  });
});

