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
import { PRESET_ROUTES } from './track.ts';

const SAMPLE_ROUTE = PRESET_ROUTES[0];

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
  assert.match(summary.modeLabel, /Grand Tour/);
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
            laneOffset: 0,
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
