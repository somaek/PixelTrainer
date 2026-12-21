/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSingleRaceNextStepAfterConditions,
  PendingRideLaunch,
  resolvePendingLaunchSummary,
  shouldOpenStartLinePairing,
} from './preRideFlow.ts';
import { CLASSIC_ROUTE } from './track.ts';

const SAMPLE_ROUTE = CLASSIC_ROUTE;

test('shouldOpenStartLinePairing auto-skips when trainer is connected and opens otherwise', () => {
  assert.equal(shouldOpenStartLinePairing({ trainerStatus: 'connected' }), false);
  assert.equal(shouldOpenStartLinePairing({ trainerStatus: 'disconnected' }), true);
  assert.equal(shouldOpenStartLinePairing({ trainerStatus: 'connecting' }), true);
  assert.equal(shouldOpenStartLinePairing({ trainerStatus: 'error' }), true);
});

test('getSingleRaceNextStepAfterConditions routes team & worlds directly to briefing and solo modes to rider', () => {
  assert.equal(getSingleRaceNextStepAfterConditions('team'), 'briefing');
  assert.equal(getSingleRaceNextStepAfterConditions('world-championships'), 'briefing');
  assert.equal(getSingleRaceNextStepAfterConditions('grand-tour'), 'rider');
  assert.equal(getSingleRaceNextStepAfterConditions('rivals'), 'rider');
  assert.equal(getSingleRaceNextStepAfterConditions('random'), 'rider');
  assert.equal(getSingleRaceNextStepAfterConditions('national-championships'), 'rider');
});

test('resolvePendingLaunchSummary produces accurate summary for solo single race', () => {
  const launch: PendingRideLaunch = {
    kind: 'single-individual',
    playerRiderId: 'pogacar',
    route: SAMPLE_ROUTE,
    pelotonSize: 40,
    makeup: 'grand-tour',
    difficulty: 'hard',
    division: 'mens',
    returnTo: 'single-rider',
  };
  const summary = resolvePendingLaunchSummary(launch);
  assert.equal(summary.isResume, false);
  assert.equal(summary.playerRiderId, 'pogacar');
  assert.equal(summary.route.id, SAMPLE_ROUTE.id);
  assert.match(summary.modeLabel, /Elite/);
  assert.match(summary.fieldSummary, /40 riders/);
  assert.match(summary.fieldSummary, /HARD/);
});

test('resolvePendingLaunchSummary marks mid-stage saved tour resume with progress label', () => {
  const launch: PendingRideLaunch = {
    kind: 'resume-stage-race-mid',
    division: 'mens',
    route: SAMPLE_ROUTE,
    returnTo: 'saved-rides',
    saveData: {
      version: 1,
      division: 'mens',
      tour: {
        id: 'test-tour',
        name: 'Test Tour',
        description: 'Demo',
        stages: [
          { id: 'st-1', stageNumber: 1, name: 'Stage 1', route: SAMPLE_ROUTE },
          { id: 'st-2', stageNumber: 2, name: 'Stage 2', route: SAMPLE_ROUTE },
        ],
      },
      currentStageIndex: 1,
      phase: 'mid-stage',
      playerRiderId: 'pogacar',
      focusedRiderId: 'pogacar',
      difficulty: 'normal',
      lockedRoster: [],
      riderStats: {},
      completedStages: [],
      updatedAt: 0,
      midStageSnapshot: {
        stageNumber: 2,
        elapsedSeconds: 420,
        lastKomAnnounced: false,
        lastFinishAnnounced: false,
        allFinishedAnnounced: false,
        winnerFinishTime: null,
        finishers: [],
        bannerCrossings: [],
        activeSectorId: 's1',
        tacticalStatusText: 'Drafting',
        final600Slowed: false,
        feedStationsMeters: [],
        announcedFeedStations: [],
        yellCooldownSec: 0,
        playerTeamOrder: 'sit-in',
        commentary: [],
        riders: [
          {
            id: 'pogacar',
            distance: 12400,
            speed: 11,
            power: 350,
            cadence: 92,
            wPrimeBal: 20000,
            glycogenPercent: 95,
            heartRate: 162,
            posture: 'hoods',
            controlMode: 'tactical',
            targetRole: 'draft',
            targetPower: 350,
            draftBenefit: 0.3,
            currentGradient: 0.02,
            isBonked: false,
            bonkTimer: 0,
            pullTimer: 0,
            fatigueIndex: 0.1,
            gelsRemaining: 1,
            gelCooldown: 0,
            harmony: 1,
            pedalAngle: 0,
            lane3dM: 0,
          },
        ],
      },
    },
  };

  const summary = resolvePendingLaunchSummary(launch);
  assert.equal(summary.isResume, true);
  assert.equal(summary.stageLabel, 'Stage 2 of 2');
  assert.match(summary.resumeProgressLabel || '', /12\.4/);
  assert.match(summary.stepBadgeLabel, /STAGE 2\/2/);
});

test('resolvePendingLaunchSummary formats Career training rides and structured workouts', () => {
  const freeRide: PendingRideLaunch = {
    kind: 'career-training',
    slotIndex: 0,
    playerRiderId: 'player-1',
    riderCriticalPower: 310,
    route: SAMPLE_ROUTE,
    pelotonSize: 6,
    difficulty: 'normal',
    division: 'mens',
    groupRideSelection: {
      division: 'mens',
      teamName: 'Alpecin - Deceuninck',
      playerRiderId: 'player-1',
      riderIds: ['player-1', 'm1', 'm2', 'm3', 'm4', 'm5'],
      trainingStyle: 'paceline',
    },
    trainingType: 'z2_group',
    durationMinutes: 60,
    rodeWithTeamLeader: true,
    targetEventId: 'season-1-evt',
    returnTo: 'career-hub',
  };
  const freeSummary = resolvePendingLaunchSummary(freeRide);
  assert.equal(freeSummary.isResume, false);
  assert.equal(freeSummary.playerRiderId, 'player-1');
  assert.match(freeSummary.stepBadgeLabel, /CAREER TRAINING/);
  assert.match(freeSummary.modeLabel, /Z2 Group Ride/);
  assert.match(freeSummary.modeLabel, /Alpecin - Deceuninck/);
  assert.match(freeSummary.fieldSummary, /60 min/);
  assert.match(freeSummary.fieldSummary, /6 riders/);

  const structured: PendingRideLaunch = {
    ...freeRide,
    pelotonSize: 1,
    groupRideSelection: { ...freeRide.groupRideSelection, riderIds: ['player-1'] },
    trainingType: 'intervals_threshold',
    structuredWorkout: {
      source: 'intervals_calendar',
      name: '3x12 Threshold',
      totalDurationSec: 3600,
      estimatedIf: 0.9,
      steps: [],
      classifiedType: 'intervals_threshold',
      specificStatSplit: {},
    },
  };
  const structuredSummary = resolvePendingLaunchSummary(structured);
  assert.match(structuredSummary.modeLabel, /Career Workout · 3x12 Threshold/);
  assert.match(structuredSummary.fieldSummary, /1 rider$/);
});

test('resolvePendingLaunchSummary formats Career single-day races across classic, nationals, and worlds', () => {
  const baseRace: Extract<PendingRideLaunch, { kind: 'career-single-day-race' }> = {
    kind: 'career-single-day-race',
    slotIndex: 0,
    scheduleItem: {
      eventId: 'season-2-flanders',
      eventName: 'Ronde van Vlaanderen',
      kind: 'season',
      tier: 1,
      stageCount: 1,
      mandatoryByDs: true,
      nominated: true,
      inviteEligible: true,
      playerDecision: 'enter',
      status: 'upcoming',
      assignedRole: 'domestique',
      trainingSessionsUsedInBlock: 0,
      reconBuffActive: false,
    },
    playerRiderId: 'player-1',
    route: SAMPLE_ROUTE,
    pelotonSize: 72,
    makeup: 'team',
    difficulty: 'hard',
    division: 'mens',
    competitionMultiplier: 2,
    preRaceRatingRank: 15,
    fieldSize: 72,
    expectedRank: 20,
    stageJob: 'protect-leader',
    referenceCpWatts: 340,
    referenceMaxSprintWatts: 1200,
    reconBuffActive: false,
    returnTo: 'career-hub',
  };

  const classicSummary = resolvePendingLaunchSummary(baseRace);
  assert.equal(classicSummary.isResume, false);
  assert.match(classicSummary.stepBadgeLabel, /CAREER RACE/);
  assert.match(classicSummary.modeLabel, /Ronde van Vlaanderen/);
  assert.match(classicSummary.fieldSummary, /72 riders · HARD/);

  const nationalsSummary = resolvePendingLaunchSummary({
    ...baseRace,
    pelotonSize: 36,
    makeup: 'national-championships',
    scheduleItem: { ...baseRace.scheduleItem, kind: 'nationals' },
  });
  assert.equal(nationalsSummary.modeLabel, 'Career National Championships');

  const worldsSummary = resolvePendingLaunchSummary({
    ...baseRace,
    pelotonSize: 60,
    makeup: 'world-championships',
    scheduleItem: { ...baseRace.scheduleItem, kind: 'worlds' },
  });
  assert.equal(worldsSummary.modeLabel, 'Career World Championships');
});

