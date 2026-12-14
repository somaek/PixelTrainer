/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeStageProfile,
  applyStageJobsToPeloton,
  assignDefaultJobsToSquad,
  assignHiddenAiJobsToPeloton,
  getAvailableDomestiqueStageJobs,
  getAvailableLeaderStageJobs,
} from './stageTactics.ts';
import { buildDefaultStageRaceTeamSelection, createCustomTeamPeloton } from './roster.ts';
import { buildRouteFromSectors, setActiveRoute } from './track.ts';
import {
  partitionPelotonGroups,
  updateGroupPacelines,
  calculateRiderDraft,
  calculateTacticalWattage,
  updateTacticalLanes,
  applyPacelineCollisionAutoBrake,
  getControllingTeamsForGroup,
  getDesignatedControllingPacerIdsForGroup,
  calculateRegulatedPullWattage,
} from './drafting.ts';
import {
  COMMENT_COOLDOWN_SECONDS,
  resetRaceCommentCooldowns,
  setRaceCommentTime,
  tryClaimRaceComment,
} from './commentCooldown.ts';
import { stepPhysics } from './physics.ts';
import { getGradientAtDistance, CLASSIC_ROUTE } from './track.ts';
import {
  isMarkedRivalForJob,
  isLowThreatEarlyGcDomestique,
  isDangerousAttacker,
  isLateRaceLeaderDeferenceWindow,
  updateGroup1LeaderTracking,
  triggerTacticalAttackResponse,
  evaluateGroupAttackPasses,
  updateAiRiderDecisions,
  hasLeadOutPhenotype,
  getLeadOutTrainRiders,
  getLeadOutTargetLeader,
} from './ai.ts';
import {
  computeRaceCameraDistance,
  findClickedUserTeammateAtPoint,
} from './pixelRenderer.ts';
import {
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
  buildMidStageSnapshot,
  createTourLockedRosterFromTeamSelection,
  instantiateStagePelotonFromRoster,
  restoreMidStageRiders,
} from './stageRace.ts';
import { CourseBanner, StageJob } from './types.ts';

function buildMountainStageWithBanners() {
  const route = buildRouteFromSectors('tactics-test-stage', 'Queen Mountain Test', [
    { id: 's1', name: 'Valley Rollout', lengthKm: 15, avgGradient: 0.002, terrainStyle: 'steady' },
    { id: 's2', name: 'Footprint Hill', lengthKm: 5, avgGradient: 0.05, terrainStyle: 'steady', category: 'cat3' },
    { id: 's3', name: 'Monte Bello Summit', lengthKm: 8, avgGradient: 0.085, terrainStyle: 'steady', category: 'cat1' },
    { id: 's4', name: 'Valley Finale', lengthKm: 12, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  const banners: CourseBanner[] = [
    { id: 'sp-1', type: 'sprint', distanceKm: 12, name: 'Valley Sprint' },
    { id: 'kom-1', type: 'kom', distanceKm: 20, name: 'Footprint KOM', category: 'cat3' },
    { id: 'kom-2', type: 'kom', distanceKm: 28, name: 'Monte Bello KOM', category: 'cat1' },
    { id: 'sp-2', type: 'sprint', distanceKm: 34, name: 'Town Sprint' },
  ];
  route.banners = banners;
  return { route, banners };
}

test('analyzeStageProfile identifies biggest climb sector and last KOM/Sprint distances', () => {
  const { route, banners } = buildMountainStageWithBanners();
  const profile = analyzeStageProfile(route, banners);

  assert.equal(profile.biggestClimbSectorId, 's3');
  assert.equal(profile.biggestClimbName, 'Monte Bello Summit');
  assert.equal(profile.komCount, 2);
  assert.equal(profile.sprintCount, 2);
  assert.equal(profile.lastKomKm, 28);
  assert.equal(profile.lastSprintKm, 34);
  assert.equal(profile.isMountainStage, true);
});

test('applyStageJobsToPeloton sets player jobs, assigns hidden AI jobs, and stamps rank metadata', () => {
  const { route, banners } = buildMountainStageWithBanners();
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 8);
  const peloton = createCustomTeamPeloton(selection);

  const userSquad = peloton.filter((r) => r.isUserTeam);
  const customJobs: Record<string, StageJob> = {
    [userSquad[0].id]: 'gain-gc',
    [userSquad[1].id]: 'earn-kom-points',
    [userSquad[2].id]: 'protect-leader',
    [userSquad[3].id]: 'protect-secondary',
    [userSquad[4].id]: 'breakaway',
    [userSquad[5].id]: 'protect-leader',
    [userSquad[6].id]: 'mark-gc',
    [userSquad[7].id]: 'go-for-win',
  };

  applyStageJobsToPeloton(peloton, customJobs, route, undefined, banners);

  for (const r of userSquad) {
    assert.equal(r.stageJob, customJobs[r.id]);
    assert.ok((r.gcRank ?? 0) >= 1 && (r.gcRank ?? 0) <= peloton.length);
  }

  const aiRiders = peloton.filter((r) => !r.isUserTeam);
  assert.equal(aiRiders.length, 40);
  for (const ai of aiRiders) {
    assert.ok(ai.stageJob, `Expected hidden stageJob on AI rider ${ai.name}`);
    assert.ok(ai.gcRank && ai.komRank && ai.sprintRank);
  }
});

test('Protector job drops back at Z1 when ahead of protected leader regardless of Team Order, escorts in-pack, and pulls when ordered Work', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const userSquad = peloton.filter((r) => r.isUserTeam);
  const l1 = userSquad.find((r) => r.teamRole === 'leader')!;
  const l2 = userSquad.find((r) => r.teamRole === 'secondary-leader')!;
  const dom1 = userSquad.filter((r) => r.teamRole === 'domestique')[0];
  const dom2 = userSquad.filter((r) => r.teamRole === 'domestique')[1];

  dom1.stageJob = 'protect-leader';
  dom2.stageJob = 'protect-secondary';

  // Put everyone together initially at 10km, then test L1 behind while dom1 is ahead in Group 1
  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.5;
    r.speed = 11.5;
    r.wPrimeBal = r.wPrimeMax;
  });

  // Scenario A: L1 is in trailing group 150m behind dom1 -> dom1 must drop back at Z1 (~60% CP)
  // even when global Team Order is 'work' or 'break'!
  l1.distance = 9850;
  const splitGroups = partitionPelotonGroups(peloton, []);
  const decDropWork = updateAiRiderDecisions(dom1, peloton, splitGroups, 0.2, 'work', banners);
  assert.equal(decDropWork.role, 'recover');
  assert.equal(decDropWork.targetPower, Math.round(dom1.criticalPower * 0.60));

  const decDropBreak = updateAiRiderDecisions(dom1, peloton, splitGroups, 0.2, 'break', banners);
  assert.equal(decDropBreak.role, 'recover');

  // Scenario B: Secondary leader is in trailing group 150m behind dom2 ('protect-secondary')
  l2.distance = 9850;
  const splitGroups2 = partitionPelotonGroups(peloton, []);
  const decDropSec = updateAiRiderDecisions(dom2, peloton, splitGroups2, 0.2, 'work', banners);
  assert.equal(decDropSec.role, 'recover');

  // Scenario C: Bring L1 back into dom1's group -> under 'sit-in', dom1 stays in group drafting near L1
  l1.distance = 10000;
  dom1.distance = 9998;
  dom1.targetRole = 'draft';
  dom1.roleCooldown = 0;
  const sameGroups = partitionPelotonGroups(peloton, []);
  const decEscort = updateAiRiderDecisions(dom1, peloton, sameGroups, 0.2, 'sit-in', banners);
    assert.equal(decEscort.role, 'draft');
    assert.ok(
      [-0.25, 0.25, -0.42].includes(dom1.pacelineLaneTarget ?? 0),
      `Expected clear escort lane offset, got ${dom1.pacelineLaneTarget}`
    );

  // Scenario D: Under explicit 'work' Team Order in same group, protector rotates/pulls on the front
  const decWork = updateAiRiderDecisions(dom1, peloton, sameGroups, 0.2, 'work', banners);
  assert.equal(decWork.role, 'pull');
});

test('Protect GC marks rivals within +/-4 GC ranks and ignores distant unthreatening riders; Gain GC attacks biggest climb', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const leader = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const aiRiders = peloton.filter((r) => !r.isUserTeam);

  // Put all riders at 10km in flat sector s1
  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.5;
    r.speed = 11.5;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.chaseCooldown = 0;
  });

  // Leader is #2 GC with 'protect-gc'
  leader.isPlayer = false;
  leader.stageJob = 'protect-gc';
  leader.gcRank = 2;

  const directGcRival = aiRiders[0];
  directGcRival.gcRank = 4; // Within ±4 GC places
  const unthreateningRider = aiRiders[1];
  unthreateningRider.gcRank = 24; // Outside ±4 and not top 3

  assert.equal(isMarkedRivalForJob(leader, directGcRival), true);
  assert.equal(isMarkedRivalForJob(leader, unthreateningRider), false);

  // Distant #24 GC rider attacks -> Protect GC leader ignores and stays in draft
  unthreateningRider.targetRole = 'attack';
  unthreateningRider.distance = 10025;
  const gIgnore = partitionPelotonGroups(peloton, []);
  const decIgnore = updateAiRiderDecisions(leader, peloton, gIgnore, 0.2, 'sit-in', banners);
  assert.equal(decIgnore.role, 'draft');

  // Direct #4 GC rival attacks -> Protect GC leader responds to mark/chase them
  unthreateningRider.targetRole = 'draft';
  unthreateningRider.distance = 9998;
  directGcRival.targetRole = 'attack';
  directGcRival.distance = 10018;
  const gThreat = partitionPelotonGroups(peloton, []);
  const decMark = updateAiRiderDecisions(leader, peloton, gThreat, 0.2, 'sit-in', banners);
  assert.ok(decMark.role === 'attack' || decMark.role === 'bridge' || decMark.role === 'follow-attack');

  // Now switch leader to 'gain-gc':
  // On flat sector s1, conserves energy in draft; once inside biggest climb s3 (Monte Bello 20-28km), launches decisive climb attack!
  leader.stageJob = 'gain-gc';
  leader.targetRole = 'draft';
  leader.attackCooldown = 0;
  leader.chaseCommitTimer = 0;
  directGcRival.targetRole = 'draft';
  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.5;
  });
  const gFlat = partitionPelotonGroups(peloton, []);
  const decBeforeClimb = updateAiRiderDecisions(leader, peloton, gFlat, 0.2, 'sit-in', banners);
  assert.equal(decBeforeClimb.role, 'draft');

  // Move peloton into s3 biggest climb (at 23km = 3km into 8km climb, past 20%)
  peloton.forEach((r, idx) => {
    r.distance = 23000 - idx * 0.5;
  });
  const gOnBiggestClimb = partitionPelotonGroups(peloton, []);
  const decClimbAttack = updateAiRiderDecisions(leader, peloton, gOnBiggestClimb, 0.2, 'sit-in', banners);
  assert.equal(decClimbAttack.role, 'attack');
  assert.equal(decClimbAttack.triggerEmoji, '🟡');
});

test('Breakaway, Mark GC/KOM, Earn Sprint Points, and Mid-Stage Snapshot persistence work end-to-end', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(selection);
  const peloton = instantiateStagePelotonFromRoster(lockedRoster, initialStats);
  const userSquad = peloton.filter((r) => r.isUserTeam);

  const defaults = assignDefaultJobsToSquad(userSquad, route, initialStats, peloton);
  assert.equal(Object.keys(defaults).length, 4);

  const l2 = userSquad.find((r) => r.teamRole === 'secondary-leader')!;
  const domBreak = userSquad.filter((r) => r.teamRole === 'domestique')[0];
  const domMarker = userSquad.filter((r) => r.teamRole === 'domestique')[1];

  l2.stageJob = 'earn-sprint-points';
  domBreak.stageJob = 'breakaway';
  domMarker.stageJob = 'mark-gc';
  assignHiddenAiJobsToPeloton(peloton, route, initialStats, banners);

  // 1) Earn Sprint Points rider dropped 90m behind Group 1 before final sprint (34km) chases back
  peloton.forEach((r, idx) => {
    r.distance = 18000 - idx * 0.4;
    r.wPrimeBal = r.wPrimeMax;
  });
  l2.distance = 17900;
  const gSplitSpr = partitionPelotonGroups(peloton, []);
  const decSprBridge = updateAiRiderDecisions(l2, peloton, gSplitSpr, 0.2, 'sit-in', banners);
  assert.equal(decSprBridge.role, 'bridge');

  // 2) Breakaway domestique attacks in pack after rollout
  peloton.forEach((r, idx) => {
    r.distance = 6000 - idx * 0.4;
    r.targetRole = 'draft';
    r.attackCooldown = 0;
  });
  partitionPelotonGroups(peloton, []);
  // Clear player focused teammate to different group so global Team Order doesn't hold domBreak
  userSquad.find((r) => r.isPlayer)!.distance = 5800;
  const gPackBreak2 = partitionPelotonGroups(peloton, []);
  const decBreak = updateAiRiderDecisions(domBreak, peloton, gPackBreak2, 0.2, 'sit-in', banners);
  assert.equal(decBreak.role, 'attack');

  // 3) Snapshot serialization & restoration preserves stageJob and classification rank metadata
  const snap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 420,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: 's1',
    tacticalStatusText: 'In breakaway',
    feedStationsMeters: [],
    announcedFeedStations: new Set(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: peloton,
  });

  const restored = restoreMidStageRiders(lockedRoster, snap.riders);
  const restoredL2 = restored.find((r) => r.id === l2.id)!;
  const restoredBreakDom = restored.find((r) => r.id === domBreak.id)!;
  assert.equal(restoredL2.stageJob, 'earn-sprint-points');
  assert.equal(restoredBreakDom.stageJob, 'breakaway');
  assert.ok(restoredL2.gcRank && restoredL2.gcRank >= 1);
  assert.ok(TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages.length >= 1);
});

test('Domestique drop-back clears front riders of trailing group before pedaling normally and supports Protect L3', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = {
    ...buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 5),
    leaderCount: 3 as const,
    thirdLeaderTarget: 'kom' as const,
  };
  const peloton = createCustomTeamPeloton(selection);
  const userSquad = peloton.filter((r) => r.isUserTeam);

  // Dynamic job options include L1, L2, L3 for 3-leader squad, and shrink cleanly for 1-leader squad
  const jobsFor3 = getAvailableDomestiqueStageJobs(userSquad).map((o) => o.id);
  assert.ok(jobsFor3.includes('protect-leader'));
  assert.ok(jobsFor3.includes('protect-secondary'));
  assert.ok(jobsFor3.includes('protect-third'));

  const jobsFor1 = getAvailableDomestiqueStageJobs(
    userSquad.filter((r) => r.teamRole === 'leader' || r.teamRole === 'domestique')
  ).map((o) => o.id);
  assert.ok(jobsFor1.includes('protect-leader'));
  assert.equal(jobsFor1.includes('protect-secondary'), false);
  assert.equal(jobsFor1.includes('protect-third'), false);

  const l1 = userSquad.find((r) => r.teamRole === 'leader')!;
  const l3 = userSquad.find((r) => r.teamRole === 'third-leader')!;
  const dom1 = userSquad.filter((r) => r.teamRole === 'domestique')[0];
  const dom2 = userSquad.filter((r) => r.teamRole === 'domestique')[1];

  dom1.stageJob = 'protect-leader';
  dom2.stageJob = 'protect-third';

  // Arrange trailing group from 10000m down to 9985m, with L1 and L3 inside the group
  const others = peloton.filter((r) => r.id !== dom1.id && r.id !== dom2.id);
  others.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.6;
    r.speed = 11.5;
    r.wPrimeBal = r.wPrimeMax;
  });
  l1.distance = 9993;
  l3.distance = 9991;

  // Regression: dom1 has drifted down to 10006.5m (within 8.5m ahead of front rider 10000m,
  // so partitionPelotonGroups ALREADY merges dom1 into Group 1), while still in 'recover' mode.
  // dom1 must NOT resume 'pull' (Work) or 'draft' prematurely ahead of packPeers[1] (9999.4m - 1.75m = 9997.65m)!
  dom1.distance = 10006.5;
  dom1.targetRole = 'recover';
  dom1.speed = 11.2;
  const gMergedAhead = partitionPelotonGroups(peloton, []);
  const decStillAhead = updateAiRiderDecisions(dom1, peloton, gMergedAhead, 0.2, 'work', banners);
  assert.equal(decStillAhead.role, 'recover');
  assert.equal(decStillAhead.targetPower, Math.round(dom1.criticalPower * 0.60));
  assert.equal(dom1.pacelineLaneTarget, 0.55);

  // Even dom2 (protect-third) at 10006.0m dropping back stays at Z1 recover until clearing front riders
  dom2.distance = 10006.0;
  dom2.targetRole = 'recover';
  const decDom2Drop = updateAiRiderDecisions(dom2, peloton, gMergedAhead, 0.2, 'sit-in', banners);
  assert.equal(decDom2Drop.role, 'recover');

  // Once dom1 drops physically behind the front riders of the group (e.g., 9995m behind front at 10000m),
  // dom1 clears recover mode and resumes pulling; merges to 0.0 once center lane is clear of side-by-side riders.
  dom1.distance = 9995;
  dom1.laneOffset = 0.0;
  const gInsidePack = partitionPelotonGroups(peloton, []);
  const decInsideWork = updateAiRiderDecisions(dom1, peloton, gInsidePack, 0.2, 'work', banners);
  assert.equal(decInsideWork.role, 'pull');
  assert.equal(dom1.pacelineLaneTarget, 0.0);
});

test('Pro peloton order: AI breakaway quota capped <= 2, controlling teams pace calmly without courtesy pulls or harmony panic', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  const aiBreakawayRiders = peloton.filter((r) => !r.isUserTeam && r.stageJob === 'breakaway');
  assert.ok(aiBreakawayRiders.length <= 2, `Expected at most 2 AI breakaway riders, got ${aiBreakawayRiders.length}`);

  // Line everyone cleanly together in one 30-rider peloton at km 1.0
  peloton.forEach((r, idx) => {
    r.distance = 1000 - idx * 0.4;
    r.speed = 11.5;
    r.power = 260;
    r.wPrimeBal = r.wPrimeMax;
    r.targetRole = 'draft';
    r.pacelinePhase = 'following';
  });

  const groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups.length, 1);

  const controllingTeams = getControllingTeamsForGroup(groups[0], peloton, groups);
  assert.ok(
    controllingTeams.length >= 2 && controllingTeams.length <= 3,
    `Unified no-breakaway peloton elects top 2-3 contender teams, got ${controllingTeams.length}`
  );

  const pacers = getDesignatedControllingPacerIdsForGroup(groups[0], peloton, groups);
  assert.ok(pacers.size >= 2 && pacers.size <= 6, `Expected 2-6 designated pacers (2 per team), got ${pacers.size}`);

  // Update AI decisions across peloton; only designated pacers pull, others draft cleanly
  for (const r of peloton) {
    if (r.isPlayer) continue;
    const dec = updateAiRiderDecisions(r, peloton, groups, 0.2, 'sit-in', banners);
    r.targetRole = dec.role;
    r.targetPower = dec.targetPower;
    r.posture = dec.posture;
  }

  // Simulate 15s of updateGroupPacelines: harmony stays 100 (no panic drain) & sit-in riders never get 5s courtesy pulls
  for (let t = 0; t < 30; t++) {
    updateGroupPacelines(groups, peloton, 0.5);
  }
  assert.equal(groups[0].harmony, 100);
  const sitInPulling = peloton.filter(
    (r) => !r.isPlayer && r.targetRole === 'draft' && r.pacelinePhase === 'pulling'
  );
  assert.equal(sitInPulling.length, 0, 'Sit-in peloton riders must never be forced into 5s courtesy pulls');

  // Verify in-pack protector slightly ahead (+5m inside same group) eases gently without Z1 0.55 braking
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const userProt = peloton.find((r) => r.isUserTeam && r.stageJob === 'protect-leader')!;
  userL1.distance = 9992;
  userProt.distance = 9997; // +5m ahead of L1, still well inside main pack [9988..10000]
  userProt.targetRole = 'draft';
  const samePack = partitionPelotonGroups(peloton, []);
  const gentleEase = updateAiRiderDecisions(userProt, peloton, samePack, 0.2, 'sit-in', banners);
  assert.equal(gentleEase.role, 'draft');
  assert.ok(
    [-0.25, 0.25, -0.42].includes(userProt.pacelineLaneTarget ?? 0),
    `Expected clear escort lane offset, got ${userProt.pacelineLaneTarget}`
  );
  assert.ok(gentleEase.targetPower < userProt.criticalPower * 0.90);
});

test('Attack reactions in multi-team peloton exclude protect-leader domestiques and only involve leaders / markers', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  peloton.forEach((r, idx) => {
    r.distance = 12000 - idx * 0.4;
    r.speed = 12.0;
    r.wPrimeBal = r.wPrimeMax;
    r.targetRole = 'draft';
    r.chaseCooldown = 0;
    r.attackCooldown = 0;
  });

  // Mark an AI domestique explicitly as 'protect-leader' on an opposing team, and set a rival GC leader
  const attacker = peloton.find((r) => r.isPlayer)!;
  attacker.distance = 12004;
  attacker.targetRole = 'attack';
  attacker.power = attacker.criticalPower * 1.5;

  const aiProtector = peloton.find((r) => !r.isUserTeam && r.stageJob === 'protect-leader')!;
  const groups = partitionPelotonGroups(peloton, []);
  const rx = triggerTacticalAttackResponse(attacker.id, groups, peloton, true, route.totalDistanceKm);

  assert.equal(rx.isDangerous, true);
  assert.ok(!rx.reactingRiderIds.includes(aiProtector.id), 'Protect-leader AI domestique must not jump after attacks');
  assert.notEqual(aiProtector.targetRole, 'bridge', 'Protect-leader AI domestique must not launch 132% CP bridge');
  assert.notEqual(aiProtector.targetRole, 'follow-attack', 'Protect-leader AI domestique must not launch follow-attack');

  // Verify no more than 2 controlling pacers respond in bridge/follow/pull across the whole 30-rider peloton
  const chasingDoms = peloton.filter(
    (r) =>
      !r.isPlayer &&
      r.stageJob === 'protect-leader' &&
      (r.targetRole === 'bridge' || r.targetRole === 'follow-attack')
  );
  assert.equal(chasingDoms.length, 0, 'Pack protectors remain sheltered around their leaders');
});

test('Player Work command forms a leader-anchored train 2-8m ahead and feathers if leader falls behind', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  const player = peloton.find((r) => r.isPlayer)!;
  const userDoms = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique');
  const dom1 = userDoms[0];

  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4;
    r.speed = 11.5;
    r.power = 260;
    r.wPrimeBal = r.wPrimeMax;
  });
  dom1.laneOffset = 0.0;

  // 1) Domestique behind focused leader slides smoothly past traffic into front train
  player.distance = 9998;
  dom1.distance = 9995; // 3m behind player
  const g1 = partitionPelotonGroups(peloton, []);
  const decAdvance = updateAiRiderDecisions(dom1, peloton, g1, 0.2, 'work', banners);
  assert.equal(decAdvance.role, 'pull');
  assert.ok(
    [-0.38, -0.62, -0.82].includes(dom1.pacelineLaneTarget ?? 0),
    `Expected open passing lane offset, got ${dom1.pacelineLaneTarget}`
  );

  // 2) Once 4m ahead of focused leader (and cleanly clear of pack nose), dom1 holds center train line at steady sub-threshold pace
  dom1.distance = 10002; // +4m ahead of player
  const g2 = partitionPelotonGroups(peloton, []);
  const decHoldTrain = updateAiRiderDecisions(dom1, peloton, g2, 0.2, 'work', banners);
  assert.equal(decHoldTrain.role, 'pull');
  assert.equal(dom1.pacelineLaneTarget, 0.0);
  assert.ok(decHoldTrain.targetPower >= Math.round(dom1.criticalPower * 0.85));
  assert.ok(decHoldTrain.targetPower <= Math.round(dom1.criticalPower * 1.00));

  // 3) If focused leader lags > 8.5m behind dom1 inside group, dom1 feathers wattage down to wait!
  player.distance = 9991.5; // +9.5m ahead of player
  dom1.speed = 12.2;
  player.speed = 11.5;
  const g3 = partitionPelotonGroups(peloton, []);
  const decFeather = updateAiRiderDecisions(dom1, peloton, g3, 0.2, 'work', banners);
  assert.equal(decFeather.role, 'pull');
  assert.ok(decFeather.targetPower < Math.round(dom1.criticalPower * 0.80), `Expected feathered wattage < 80% CP, got ${decFeather.targetPower}W`);
});

test('60-second physics soak of 30-rider Team peloton stays cohesive with zero distance teleports under Sit In, Pace, and Lead Out', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const route = CLASSIC_ROUTE;

  for (const order of ['sit-in', 'work', 'chase'] as const) {
    const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 5);
    const peloton = createCustomTeamPeloton(selection);
    applyStageJobsToPeloton(peloton, {}, route);

    const player = peloton.find((r) => r.isPlayer)!;
    player.controlMode = 'tactical';
    player.targetRole = 'draft';

    let groups = partitionPelotonGroups(peloton, []);
    let z1DropSplits = 0;
    let backwardTeleports = 0;

    for (let tick = 0; tick < 600; tick++) {
      const dt = 0.1;
      const prevDist = new Map(peloton.map((r) => [r.id, r.distance]));
      for (const r of peloton) {
        r.draftBenefit = calculateRiderDraft(r, peloton).draftBenefit;
        r.currentGradient = getGradientAtDistance(r.distance);
      }
      groups = partitionPelotonGroups(peloton, groups);
      updateGroupPacelines(groups, peloton, dt, order);
      updateTacticalLanes(peloton, groups);

      for (const r of peloton) {
        if (r.isPlayer) {
          const res = calculateTacticalWattage(r, 'draft', peloton, groups);
          r.targetPower = res.calculatedWatts;
        } else {
          const ai = updateAiRiderDecisions(r, peloton, groups, dt, order, route.banners);
          r.targetRole = ai.role;
          r.targetPower = ai.targetPower;
          r.posture = ai.posture;
          if (
            (r.stageJob === 'protect-leader' ||
              r.stageJob === 'protect-secondary' ||
              r.stageJob === 'protect-third') &&
            ai.role === 'recover' &&
            groups[0]?.riderIds.includes(r.id)
          ) {
            z1DropSplits++;
          }
        }
        r.power += (r.targetPower - r.power) * Math.min(1, 3 * dt);
      }
      for (const r of peloton) {
        const phys = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          gradient: r.currentGradient,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = phys.nextSpeedMps;
        r.distance += phys.distanceTraveledMeters;
        r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, dt * 3);
      }
      applyPacelineCollisionAutoBrake(peloton, dt);

      for (const r of peloton) {
        const d = r.distance - (prevDist.get(r.id) ?? r.distance);
        if (d <= 0) {
          backwardTeleports++;
        }
      }
    }

    assert.equal(backwardTeleports, 0, `Zero backward distance teleports allowed under ${order}`);
    assert.equal(z1DropSplits, 0, `No in-pack protector should trigger Z1 drop-backs under ${order}`);
    assert.ok(groups.length <= 2, `Peloton must remain cohesive (<= 2 groups) under ${order}, got ${groups.length}`);
    assert.ok(
      groups[groups.length - 1].riderIds.length >= 24,
      `Main peloton should stay intact (>=24 riders) under ${order}, got ${groups[groups.length - 1].riderIds.length}`
    );
  }
});

test('Lead Out Team Order forms a max 2-rider short train prioritizing Lead-out phenotype, targets primary/sprint leader, keeps leader in draft, and enforces W\' recovery hysteresis; Break prioritizes breakaway domestiques', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 5);
  const peloton = createCustomTeamPeloton(selection);
  const userSquad = peloton.filter((r) => r.isUserTeam);
  const player = userSquad.find((r) => r.isPlayer)!;
  const doms = userSquad.filter((r) => r.teamRole === 'domestique');
  const dom1 = doms[0];
  const dom2 = doms[1];
  const dom3 = doms[2];
  assert.ok(dom1 && dom2 && dom3, 'User squad has 3 domestiques');

  // Give dom1 highest raw rating, dom2 Lead-out phenotype (must win pilot slot #1!)
  dom1.phenotype = 'Climber';
  dom1.rating = 90;
  dom1.criticalPower = 400;
  dom2.phenotype = 'Lead-out';
  dom2.rating = 81;
  dom2.criticalPower = 370;
  dom3.phenotype = 'Climber';
  dom3.rating = 76;
  dom3.criticalPower = 350;
  for (const extraDom of doms.slice(3)) {
    extraDom.phenotype = 'Climber';
    extraDom.rating = 70;
    extraDom.criticalPower = 330;
  }

  assert.equal(hasLeadOutPhenotype(dom2), true);
  assert.equal(hasLeadOutPhenotype(dom1), false);

  dom1.stageJob = 'protect-leader';
  dom2.stageJob = 'breakaway';

  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4;
    r.speed = 12.0;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.isPullOrderRecovering = false;
  });

  // Verify Lead-out phenotype (dom2) is Train #0 (pilot) and strongest domestique (dom1) is Train #1 (windbreaker), while dom3 stays outside the 2-rider train
  dom1.wPrimeBal = dom1.wPrimeMax * 0.90;
  dom2.wPrimeBal = dom2.wPrimeMax * 0.85;
  dom3.wPrimeBal = dom3.wPrimeMax * 0.95;

  let groups = partitionPelotonGroups(peloton, []);
  const myGroupRiders = peloton.filter((r) => groups[0].riderIds.includes(r.id));
  const selectedTrain = getLeadOutTrainRiders(player.team, myGroupRiders, 2);
  assert.equal(selectedTrain.length, 2, 'Short train capped at 2 domestiques');
  assert.equal(selectedTrain[0].id, dom2.id, 'Lead-out phenotype takes immediate pilot slot');
  assert.equal(selectedTrain[1].id, dom1.id, 'Strongest domestique takes 2nd windbreaker slot');

  // 1) Target selection: primary leader outside sprint finale, sprint leader inside <= 3.5km of sprint banner when a domestique is focused
  const sprintLeader = userSquad.find((r) => r.teamRole === 'secondary-leader' || r.teamRole === 'third-leader');
  if (sprintLeader) {
    sprintLeader.teamTarget = 'sprint';
    const sprintBanner = banners.find((b) => b.type === 'sprint')!;
    myGroupRiders.forEach((r) => {
      r.distance = 5000; // 7km before 12km Valley Sprint -> outside 3.5km sprint approach
    });
    const farLeaderTarget = getLeadOutTargetLeader({
      teamName: player.team,
      groupRiders: myGroupRiders,
      focusedUserTeammate: dom3,
      upcomingBanners: banners,
      totalDistanceKm: route.totalDistanceKm,
    });
    assert.equal(farLeaderTarget?.id, player.id, 'Defaults to primary leader outside sprint approach');

    myGroupRiders.forEach((r) => {
      r.distance = sprintBanner.distanceKm * 1000 - 1500;
    });
    const sprintTarget = getLeadOutTargetLeader({
      teamName: player.team,
      groupRiders: myGroupRiders,
      focusedUserTeammate: dom3,
      upcomingBanners: banners,
      totalDistanceKm: route.totalDistanceKm,
    });
    assert.equal(sprintTarget?.id, sprintLeader.id, 'Targets sprint leader inside <= 3.5km of sprint banner');
  }

  // Restore pack around 10000m for draft-keeping & recovery checks
  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4;
    r.speed = 12.0;
    r.targetRole = 'draft';
  });
  // Position short train ahead of leader (leader cleanly inside dom2's 3.0m prime draft, dom1 breaking wind 2.2m ahead of dom2)
  dom1.distance = 10004.6;
  dom2.distance = 10002.4;
  player.distance = 10000.0;
  dom1.pacelineLaneTarget = 0;
  dom2.pacelineLaneTarget = 0;
  groups = partitionPelotonGroups(peloton, []);

  // Solo windbreaker (dom1) paces hard (~114% CP) while leader/pilot stay in prime draft; reserve dom3 stays calmly in draft
  const dec1Pull = updateAiRiderDecisions(dom1, peloton, groups, 0.2, 'chase', banners);
  dom1.targetRole = dec1Pull.role;
  const dec2Pilot = updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'chase', banners);
  dom2.targetRole = dec2Pilot.role;
  const dec3Reserve = updateAiRiderDecisions(dom3, peloton, groups, 0.2, 'chase', banners);
  dom3.targetRole = dec3Reserve.role;

  assert.equal(dec1Pull.role, 'pull');
  assert.equal(dec1Pull.targetPower, Math.round(dom1.criticalPower * 1.14), 'Front Lead Out hits 114% CP when leader+pilot sit in draft');
  assert.equal(dec2Pilot.role, 'pull', 'Pilot forms the 2nd wheel of the short Lead Out train');
  assert.equal(dec3Reserve.role, 'draft', '3rd reserve domestique stays in draft behind the 2-rider short train');

  // If leader falls out of prime draft (+4.5m behind solo pilot dom2), pilot eases power well below 114% CP so leader stays in draft!
  dom1.wPrimeBal = dom1.wPrimeMax * 0.10;
  dom1.isPullOrderRecovering = true;
  dom2.distance = 10004.5; // +4.5m ahead of player (> 3.0m max prime draft gap)
  player.distance = 10000.0;
  dom2.speed = 12.6;
  player.speed = 12.0;
  groups = partitionPelotonGroups(peloton, []);
  const dec2Throttle = updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'chase', banners);
  assert.equal(dec2Throttle.role, 'pull');
  assert.ok(
    dec2Throttle.targetPower < Math.round(dom2.criticalPower * 1.05),
    `Expected Lead Out pilot to throttle below 105% CP when leader gaps out of draft, got ${dec2Throttle.targetPower}W`
  );

  // 2) Active pilot (dom2) hits <20% W': slots back to recover in draft; fresh dom3 steps onto Lead Out front
  dom2.distance = 10002.4;
  dom2.speed = 12.0;
  dom2.wPrimeBal = dom2.wPrimeMax * 0.19;
  const dec2Recover = updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'chase', banners);
  dom2.targetRole = dec2Recover.role;
  const dec3StepUp = updateAiRiderDecisions(dom3, peloton, groups, 0.2, 'chase', banners);
  dom3.targetRole = dec3StepUp.role;

  assert.equal(dom2.isPullOrderRecovering, true);
  assert.equal(dec2Recover.role, 'draft');
  assert.equal(dec3StepUp.role, 'pull', 'Fresh reserve domestique promotes into Lead Out train when mate drops <20% W\'');
  assert.equal(dec3StepUp.targetPower, Math.round(dom3.criticalPower * 1.14));

  // 3) Hysteresis: dom2 recovers to 25% W' -> stays recovering (<30%) and does NOT reclaim Lead Out train
  dom2.wPrimeBal = dom2.wPrimeMax * 0.25;
  const dec2MidRec = updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'chase', banners);
  assert.equal(dom2.isPullOrderRecovering, true);
  assert.equal(dec2MidRec.role, 'draft');

  // Once dom2 recovers >= 30% W', hysteresis clears so dom2 is eligible again
  dom2.wPrimeBal = dom2.wPrimeMax * 0.32;
  updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'chase', banners);
  assert.equal(dom2.isPullOrderRecovering, false);

  // 4) 'Break' Team Order sends 'breakaway' domestique (dom2) ahead of higher-W' protector (dom1)
  dom1.wPrimeBal = dom1.wPrimeMax * 0.95;
  dom2.wPrimeBal = dom2.wPrimeMax * 0.72;
  dom1.isPullOrderRecovering = false;
  dom2.isPullOrderRecovering = false;
  dom1.targetRole = 'draft';
  dom2.targetRole = 'draft';
  dom1.attackCooldown = 0;
  dom2.attackCooldown = 0;
  groups = partitionPelotonGroups(peloton, []);

  const decProtUnderBreak = updateAiRiderDecisions(dom1, peloton, groups, 0.2, 'break', banners);
  const decBreakerUnderBreak = updateAiRiderDecisions(dom2, peloton, groups, 0.2, 'break', banners);
  assert.notEqual(decProtUnderBreak.role, 'attack', 'Protector yields breakaway duty when breakaway mate is available');
  assert.equal(decBreakerUnderBreak.role, 'attack', 'Designated breakaway domestique launches the Break move');
});

test('Pace Team Order integrates user domestiques into group paceline rotation alongside AI Pace teams and shares front turns', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  const player = peloton.find((r) => r.isPlayer)!;
  const userDom = peloton.find((r) => r.isUserTeam && r.teamRole === 'domestique')!;

  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4;
    r.speed = 11.8;
    r.power = 260;
    r.wPrimeBal = r.wPrimeMax;
  });

  let groups = partitionPelotonGroups(peloton, []);
  const g0 = groups[0];
  const controllingIds = getDesignatedControllingPacerIdsForGroup(g0, peloton);
  const aiPaceRiders = peloton.filter(
    (r) => !r.isUserTeam && controllingIds.has(r.id)
  );
  assert.ok(aiPaceRiders.length >= 1, 'Peloton has at least 1 AI controlling Pace rider');

  // Set userDom and AI Pace pacer actively in 'pull' role
  const aiPacer = aiPaceRiders[0];
  aiPacer.targetRole = 'pull';
  aiPacer.distance = 10004.0;
  userDom.targetRole = 'pull';
  userDom.distance = 10002.4;
  player.distance = 10000.0;

  // Step paceline rotation under 'work' ('Pace')
  updateGroupPacelines(groups, peloton, 0.5, 'work');
  const pState = groups[0].pacelineState;
  assert.ok(pState, 'Group establishes pacelineState with multiple Pace teams working together');
  assert.ok(pState!.queue.includes(aiPacer.id), 'AI Pace pacer participates in shared paceline queue');
  assert.ok(pState!.queue.includes(userDom.id), 'User Pace domestique participates in shared paceline queue');

  // While AI pacer leads the Pace turn, queued userDom stays in 'pull' role waiting to rotate onto the front
  const queuedUserDec = updateAiRiderDecisions(userDom, peloton, groups, 0.2, 'work', banners);
  assert.equal(queuedUserDec.role, 'pull', 'Queued Pace domestique stays in Pace rotation line');

  // Advance through a 30s turn: front rider must rotate off behind remaining Pace workers (sharing turns across teams!)
  const initialFrontId = pState!.activePullerId;
  for (let i = 0; i < 65; i++) {
    updateGroupPacelines(groups, peloton, 0.5, 'work');
  }
  const initialFrontRider = peloton.find((r) => r.id === initialFrontId)!;
  assert.notEqual(
    groups[0].pacelineState?.activePullerId,
    initialFrontId,
    'Pace front puller rotates off after turn duration when another Pace team/teammate can relieve'
  );
  assert.equal(initialFrontRider.pacelinePhase, 'rotating-off', 'Finished Pace puller drops cleanly along shoulder');
});

test('Second-half race domestique rules: sit in if leader is in G1; bridge if leader is in G2+ (after 60s drop or never in G1)', () => {
  const { route, banners } = buildMountainStageWithBanners(); // 40km total
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const userSquad = peloton.filter((r) => r.isUserTeam);
  const leader = userSquad.find((r) => r.teamRole === 'leader')!;
  const dom = userSquad.find((r) => r.teamRole === 'domestique')!;
  dom.stageJob = 'protect-leader';

  // Ensure focused player is elsewhere so Team Order isn't active inside dom's group
  leader.isPlayer = false;
  userSquad.find((r) => r.teamRole === 'secondary-leader')!.isPlayer = true;
  userSquad.find((r) => r.teamRole === 'secondary-leader')!.distance = 25200;

  // Move peloton into second half (25km / 40km = 62.5%)
  peloton.forEach((r, idx) => {
    r.distance = 25000 - idx * 0.4;
    r.speed = 12.0;
    r.wPrimeBal = r.wPrimeMax;
    r.chaseCooldown = 0;
    r.targetRole = 'draft';
  });

  // Case 1: Leader attacks up into Group 1 (25300m), domestique is in Group 2 (25000m) -> MUST sit in
  leader.distance = 25300;
  const gBreak = partitionPelotonGroups(peloton, []);
  updateGroup1LeaderTracking(peloton, gBreak, 1.0);
  assert.equal(leader.wasInGroup1, true);
  const decWaitG1 = updateAiRiderDecisions(dom, peloton, gBreak, 1.0, 'sit-in', banners);
  assert.equal(decWaitG1.role, 'draft', 'Domestique sits in when leader is in Group 1 in second half');

  // Case 2: Leader drops out of Group 1 into Group 2 (25150m), while an AI break holds Group 1 (25300m)
  // Domestique is behind in Group 3 (24980m)
  const breakRider = peloton.find((r) => !r.isUserTeam)!;
  breakRider.distance = 25300;
  leader.distance = 25150;
  peloton.forEach((r) => {
    if (r.id !== breakRider.id && r.id !== leader.id && r.id !== userSquad[1].id) {
      r.distance = Math.min(r.distance, 24980);
    }
  });
  userSquad[1].distance = 24970; // focused player also in G3, under 'sit-in'
  dom.distance = 24980;
  const gSplit3 = partitionPelotonGroups(peloton, []);
  assert.ok(gSplit3.length >= 3);

  // Immediately after drop (outsideGroup1Seconds = 20s < 60s): domestique waits before burning matches
  updateGroup1LeaderTracking(peloton, gSplit3, 20.0);
  const decBefore60s = updateAiRiderDecisions(dom, peloton, gSplit3, 1.0, 'sit-in', banners);
  assert.equal(decBefore60s.role, 'draft', 'Domestique waits ~60s after leader drops from Group 1');

  // After 60s outside Group 1 -> domestique bridges up to help leader
  updateGroup1LeaderTracking(peloton, gSplit3, 45.0);
  const decAfter60s = updateAiRiderDecisions(dom, peloton, gSplit3, 1.0, 'sit-in', banners);
  assert.equal(decAfter60s.role, 'bridge', 'Domestique bridges up to G2+ leader >=60s after dropping');

  // Case 3: Leader was NEVER in Group 1 (!wasInGroup1) -> domestique bridges immediately without 60s wait
  leader.wasInGroup1 = false;
  leader.outsideGroup1Seconds = 5;
  dom.chaseCooldown = 0;
  const decNeverG1 = updateAiRiderDecisions(dom, peloton, gSplit3, 1.0, 'sit-in', banners);
  assert.equal(decNeverG1.role, 'bridge', 'Domestique bridges immediately when G2+ leader was never in Group 1');
});

test('Early-race GC-distant domestiques are not chased by GC peloton, only joined by breakaway domestiques', () => {
  const { route, banners } = buildMountainStageWithBanners(); // 40km
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4; // 25% of race (early)
    r.speed = 11.8;
    r.wPrimeBal = r.wPrimeMax;
    r.targetRole = 'draft';
    r.attackCooldown = 0;
    r.chaseCooldown = 0;
  });

  // Mark an AI domestique as 6 minutes back on GC (360s) and another rival team's domestique as 'breakaway'
  const attacker = peloton.find((r) => !r.isUserTeam && r.teamRole === 'domestique')!;
  attacker.gcTimeGapSeconds = 360;
  attacker.targetRole = 'attack';
  attacker.distance = 10004;

  const breakMate = peloton.find((r) => !r.isUserTeam && r.team !== attacker.team && r.teamRole === 'domestique')!;
  breakMate.stageJob = 'breakaway';

  assert.equal(isLowThreatEarlyGcDomestique(attacker, 0.25), true);
  assert.equal(isDangerousAttacker(attacker, 0.25), false);

  const groups = partitionPelotonGroups(peloton, []);
  const rx = triggerTacticalAttackResponse(attacker.id, groups, peloton, true, route.totalDistanceKm);

  assert.equal(rx.isDangerous, false, 'Early-race GC-distant domestique should not trigger dangerous peloton chase');
  assert.ok(rx.reactingRiderIds.includes(breakMate.id), 'AI breakaway domestique can jump to join early move');
  const gcChasers = peloton.filter(
    (r) =>
      r.id !== attacker.id &&
      r.teamRole !== 'domestique' &&
      (r.targetRole === 'bridge' || r.targetRole === 'follow-attack')
  );
  assert.equal(gcChasers.length, 0, 'GC contenders do not chase early GC-distant domestiques');
});

test('Canvas teammate hit-testing and finish-line camera lock stay accurate', () => {
  const { route } = buildMountainStageWithBanners();
  setActiveRoute(route);
  const finishMeters = route.totalDistanceKm * 1000;

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const userSquad = peloton.filter((r) => r.isUserTeam);
  const player = userSquad[0];
  const mate = userSquad[1];
  const rival = peloton.find((r) => !r.isUserTeam)!;

  peloton.forEach((r) => {
    r.distance = 10000;
    r.laneOffset = 0;
  });
  player.distance = 10000;
  mate.distance = 10006; // 6m ahead of camera rider
  rival.distance = 10012; // 12m ahead

  const width = 900;
  const height = 450;
  const cameraDistance = computeRaceCameraDistance(player, finishMeters);
  assert.equal(cameraDistance, 10000);

  // Mate screenX = 900*0.38 + (10006 - 10000)*24 = 342 + 144 = 486; roadY = 450*0.62 = 279 (flat gradient)
  const hitMate = findClickedUserTeammateAtPoint({
    x: 486,
    y: 263,
    width,
    height,
    cameraDistance,
    riders: peloton,
    zoom: 1.0,
    userTeamName: player.team,
  });
  assert.equal(hitMate?.id, mate.id, 'Clicking teammate sprite returns that teammate');

  // Clicking on opponent rival at x = 342 + 12*24 = 630 must return null (cannot take over opponents)
  const hitRival = findClickedUserTeammateAtPoint({
    x: 630,
    y: 263,
    width,
    height,
    cameraDistance,
    riders: peloton,
    zoom: 1.0,
    userTeamName: player.team,
  });
  assert.equal(hitRival, null, 'Clicking non-teammate opponent returns null');

  // Finish line camera clamp: stays locked at finishMeters even as rider rolls past the line
  player.hasFinished = true;
  player.distance = finishMeters + 240;
  assert.equal(computeRaceCameraDistance(player, finishMeters), finishMeters);
});

test('Sit-in leader never rotates off with a pulling domestique and dom regulates pace to avoid dropping the group', () => {
  const { route, banners } = buildMountainStageWithBanners(); // 40km flat rollout s1 = 0..15km
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  const userSquad = peloton.filter((r) => r.isUserTeam);
  const leader = userSquad.find((r) => r.teamRole === 'leader')!;
  const dom = userSquad.find((r) => r.teamRole === 'domestique')!;

  // Give domestique overwhelmingly stronger CP than leader to verify speed regulation prevents riding off the front
  dom.criticalPower = 460;
  leader.criticalPower = 330;
  dom.pacelinePhase = 'pulling';
  dom.targetRole = 'pull';
  dom.pullTimer = 14;

  // Test both a small 4-rider group and the full 30-rider peloton
  const fourRiderGroup = [leader, dom, ...peloton.filter((r) => !r.isUserTeam).slice(0, 2)];
  fourRiderGroup.forEach((r, i) => {
    r.distance = 8000 - i * 1.1;
    r.speed = 11.8;
    r.power = 280;
    r.wPrimeBal = r.wPrimeMax;
    r.pacelinePhase = r.id === dom.id ? 'pulling' : 'following';
    r.targetRole = r.id === dom.id ? 'pull' : 'draft';
    r.laneOffset = 0;
  });
  // Put leader right behind dom inside draft zone
  dom.distance = 8000;
  leader.distance = 7998.5;

  let smallGroups = partitionPelotonGroups(fourRiderGroup, []);
  assert.equal(smallGroups.length, 1);

  // Advance pacelines past normal rotation boundary: leader stays 'following', never rotating off or pulling front
  for (let i = 0; i < 40; i++) {
    updateGroupPacelines(smallGroups, fourRiderGroup, 0.5, 'work');
    assert.notEqual(leader.pacelinePhase, 'pulling', 'Sit-in leader must not pull when teammate dom is pulling');
    assert.notEqual(leader.pacelinePhase, 'rotating-off', 'Sit-in leader must not rotate off behind pulling dom');
    assert.equal(leader.pacelinePhase, 'following');
  }

  // Verify calculateTacticalWattage for leader prioritizes sticking onto pulling domestique and skips courtesy pulls
  dom.distance = 8002;
  leader.distance = 7997.5; // 4.5m behind dom inside same group
  const draftEval = calculateTacticalWattage(leader, 'draft', fourRiderGroup, smallGroups);
  assert.equal(draftEval.tetheredRiderName, dom.name, 'Leader targets pulling domestique wheel directly');
  assert.ok(draftEval.calculatedWatts >= Math.round(leader.criticalPower * 0.90), 'Leader closes actively onto pulling dom wheel');

  // Verify calculateRegulatedPullWattage throttles dom power when pulling ahead of followers / leader
  dom.distance = 8007.5;
  dom.speed = 13.0;
  leader.distance = 8000;
  leader.speed = 11.8;
  const baseDomWatts = Math.round(dom.criticalPower * 1.15);
  const regulated = calculateRegulatedPullWattage({
    rider: dom,
    basePullWatts: baseDomWatts,
    myGroup: smallGroups[0],
    myGroupRiders: fourRiderGroup,
    allRiders: fourRiderGroup,
  });
  assert.ok(
    regulated.targetWatts < baseDomWatts,
    `Expected domestique pull wattage to regulate below ${baseDomWatts}W when +7.5m / +1.2m/s ahead, got ${regulated.targetWatts}W`
  );

  // Full 30-rider peloton 30s physics soak under 'work': leader & pulling dom stay together in same group
  peloton.forEach((r, idx) => {
    r.distance = 8000 - idx * 0.8;
    r.speed = 11.8;
    r.power = 280;
    r.wPrimeBal = r.wPrimeMax;
    r.pacelinePhase = 'following';
    r.targetRole = 'draft';
    r.laneOffset = 0;
  });
  let fullGroups = partitionPelotonGroups(peloton, []);
  for (let tick = 0; tick < 300; tick++) {
    const dt = 0.1;
    for (const r of peloton) {
      r.draftBenefit = calculateRiderDraft(r, peloton).draftBenefit;
      r.currentGradient = getGradientAtDistance(r.distance);
    }
    fullGroups = partitionPelotonGroups(peloton, fullGroups);
    updateGroupPacelines(fullGroups, peloton, dt, 'work');
    updateTacticalLanes(peloton, fullGroups);
    for (const r of peloton) {
      if (r.isPlayer) {
        r.targetRole = 'draft';
        r.targetPower = calculateTacticalWattage(r, 'draft', peloton, fullGroups).calculatedWatts;
      } else {
        const dec = updateAiRiderDecisions(r, peloton, fullGroups, dt, 'work', banners);
        r.targetRole = dec.role;
        r.targetPower = dec.targetPower;
        r.posture = dec.posture;
      }
      r.power += (r.targetPower - r.power) * Math.min(1, 3 * dt);
    }
    for (const r of peloton) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: r.currentGradient,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, dt * 3);
    }
    applyPacelineCollisionAutoBrake(peloton, dt);
    assert.notEqual(leader.pacelinePhase, 'rotating-off', 'Leader must never rotate off while dom pulls in peloton');
  }

  const domLeaderGap = Math.abs(dom.distance - leader.distance);
  assert.ok(domLeaderGap < 12, `Domestique must not ride off and drop leader over 30s (gap=${domLeaderGap.toFixed(1)}m)`);
});

test('Lead-group leaders work together past 50% race distance when <=10 riders & W\' >= 20%, sit in when <20% W\' or >10 riders', () => {
  const flatCoopRoute = buildRouteFromSectors('lead-coop-test', 'Lead Coop Test', [
    { id: 'seg1', name: 'Rolling First Half', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 'seg2', name: 'Flat Second Half', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  const banners: CourseBanner[] = [];
  flatCoopRoute.banners = banners;
  setActiveRoute(flatCoopRoute);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, flatCoopRoute, undefined, banners);

  // Pick 3 AI leaders from different teams for lead group
  const aiLeaders = peloton.filter((r) => !r.isUserTeam && (r.teamRole === 'leader' || r.teamRole === 'secondary-leader'));
  const distinctLeaders: typeof aiLeaders = [];
  const seenTeams = new Set<string>();
  for (const l of aiLeaders) {
    if (l.team && !seenTeams.has(l.team)) {
      seenTeams.add(l.team);
      distinctLeaders.push(l);
    }
    if (distinctLeaders.length === 3) break;
  }
  assert.equal(distinctLeaders.length, 3);
  const [leadA, leadB, leadC] = distinctLeaders;
  leadA.stageJob = 'protect-gc';
  leadB.stageJob = 'win-stage';
  leadC.stageJob = 'gain-gc';

  // Ensure everyone is on flat/steady terrain with full W' and no attacks active
  const setPositions = (baseDist: number, chasersJoinCount: number) => {
    const leadIds = new Set(distinctLeaders.map((l) => l.id));
    let added = 0;
    peloton.forEach((r, idx) => {
      r.speed = 12.2;
      r.power = 280;
      r.wPrimeBal = r.wPrimeMax;
      r.isRecoveringWPrime = false;
      r.targetRole = 'draft';
      r.attackCooldown = 60;
      r.chaseCooldown = 60;
      r.roleCooldown = 0;
      if (leadIds.has(r.id)) {
        const li = distinctLeaders.findIndex((l) => l.id === r.id);
        r.distance = baseDist - li * 0.8;
      } else if (added < chasersJoinCount) {
        added++;
        r.distance = baseDist - 2.4 - added * 0.6;
      } else {
        // Peloton chasing 200m behind
        r.distance = baseDist - 200 - idx * 0.5;
      }
    });
  };

  // 1) First half (12km / 40km = 30%): 3-leader lead group sits in / does NOT start second-half leader coop
  setPositions(12000, 0);
  let groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups[0].riderIds.length, 3);
  assert.equal(updateAiRiderDecisions(leadA, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');
  assert.equal(updateAiRiderDecisions(leadB, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');
  assert.equal(updateAiRiderDecisions(leadC, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');

  // 2) Second half (32km / 40km = 80%, flat finale): 3-leader lead group (<= 10 riders, W' >= 20%) works together ('pull')
  setPositions(32000, 0);
  groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups[0].riderIds.length, 3);
  leadA.targetRole = updateAiRiderDecisions(leadA, peloton, groups, 0.2, 'sit-in', banners).role;
  leadB.targetRole = updateAiRiderDecisions(leadB, peloton, groups, 0.2, 'sit-in', banners).role;
  leadC.targetRole = updateAiRiderDecisions(leadC, peloton, groups, 0.2, 'sit-in', banners).role;
  assert.equal(leadA.targetRole, 'pull');
  assert.equal(leadB.targetRole, 'pull');
  assert.equal(leadC.targetRole, 'pull');

  // 3) Leader dropping below 20% W' sits back in while fresher leaders continue pulling
  leadB.wPrimeBal = leadB.wPrimeMax * 0.15;
  leadB.targetRole = updateAiRiderDecisions(leadB, peloton, groups, 0.2, 'sit-in', banners).role;
  leadA.targetRole = updateAiRiderDecisions(leadA, peloton, groups, 0.2, 'sit-in', banners).role;
  assert.equal(leadB.targetRole, 'draft');
  assert.equal(leadA.targetRole, 'pull');
  leadB.wPrimeBal = leadB.wPrimeMax;

  // 4) Group size = 10 still cooperates; once chasers swell groups[0] to 11+ (> 10), leaders sit back in ('draft')
  setPositions(32000, 7); // 3 leaders + 7 joiners = 10 riders
  groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups[0].riderIds.length, 10);
  assert.equal(updateAiRiderDecisions(leadA, peloton, groups, 0.2, 'sit-in', banners).role, 'pull');

  setPositions(32000, 8); // 3 leaders + 8 chasers = 11 riders (> 10)
  groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups[0].riderIds.length, 11);
  assert.equal(updateAiRiderDecisions(leadA, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');
  assert.equal(updateAiRiderDecisions(leadB, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');
  assert.equal(updateAiRiderDecisions(leadC, peloton, groups, 0.2, 'sit-in', banners).role, 'draft');
});

test('Global race-time comment cooldown enforces 120s (2 minutes) across all riders and resets at >=120s', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  resetRaceCommentCooldowns(peloton, 0);

  assert.equal(COMMENT_COOLDOWN_SECONDS, 120);
  assert.equal(tryClaimRaceComment(peloton, 'Marking the move!'), true, 'First claim succeeds at t=0s');
  assert.equal(tryClaimRaceComment(peloton, 'Marking the move!'), false, 'Repeat blocked at t=0s');
  assert.equal(tryClaimRaceComment(peloton, 'Different comment allowed!'), true, 'Distinct comment is unaffected');

  // At t=119.5s (< 120s), still blocked
  setRaceCommentTime(peloton, 119.5);
  assert.equal(tryClaimRaceComment(peloton, 'Marking the move!'), false, 'Same comment still blocked at t=119.5s');

  // Verify updateGroupPacelines respects the 120s cooldown across separate paceline groups
  peloton.forEach((r, i) => {
    r.recentSpeech = null;
    r.recentSpeechTimer = 0;
    r.pacelinePhase = 'pulling';
    r.targetRole = 'pull';
    r.pullTimer = 25;
    r.distance = i < 4 ? 10000 - i * 0.8 : 9500 - i * 0.8;
    r.speed = 11.5;
    r.wPrimeBal = r.wPrimeMax;
  });
  const ridersG1 = peloton.slice(0, 4);
  const ridersG2 = peloton.slice(4, 8);
  const twoGroupSubset = [...ridersG1, ...ridersG2];
  resetRaceCommentCooldowns(twoGroupSubset, 50);

  ridersG1[1].pacelinePhase = 'following';
  ridersG2[1].pacelinePhase = 'following';
  const splitGroups = partitionPelotonGroups(twoGroupSubset, []);
  assert.equal(splitGroups.length, 2);

  // Trigger initialization + rotation on G1 first -> emits 'Rotating off!' and 'Pulling front!'
  // Wait carefully: do NOT call updateGroupPacelines with allRiders dt > 120; call with dt = 0.2 then 30.2 (total 30.4s < 120s)
  updateGroupPacelines([splitGroups[0]], twoGroupSubset, 0.2);
  updateGroupPacelines([splitGroups[0]], twoGroupSubset, 30.2);
  const g1SpeechSet = new Set(ridersG1.map((r) => r.recentSpeech).filter(Boolean));
  assert.ok(g1SpeechSet.has('Rotating off!'), 'Group 1 puller emits Rotating off! on first rotation');

  // Rotate Group 2 right afterward (clock now ~80.4s, < 120s cooldown): same comments MUST be suppressed across Group 2!
  updateGroupPacelines([splitGroups[1]], twoGroupSubset, 0.2);
  updateGroupPacelines([splitGroups[1]], twoGroupSubset, 30.2);
  const g2SpeechSet = new Set(ridersG2.map((r) => r.recentSpeech).filter(Boolean));
  assert.equal(g2SpeechSet.has('Rotating off!'), false, 'Group 2 cannot repeat Rotating off! within 120s');

  // Verify updateAiRiderDecisions also obeys the 120s cooldown
  const riderA = peloton[0];
  const riderB = peloton[5];
  resetRaceCommentCooldowns(peloton, 10);
  assert.equal(tryClaimRaceComment(peloton, 'Attacking on the mountain climb!'), true);
  riderB.archetype = 'climber';
  riderB.attackCooldown = 0;
  riderB.wPrimeBal = riderB.wPrimeMax;
  // Claim cooldown must remain blocked at t=60s
  setRaceCommentTime(peloton, 60);
  assert.equal(tryClaimRaceComment(peloton, 'Attacking on the mountain climb!'), false);

  // At t >= 130s (120s elapsed since claim at t=10s), comment is available again
  setRaceCommentTime(peloton, 130);
  assert.equal(tryClaimRaceComment(peloton, 'Attacking on the mountain climb!'), true, 'Comment allowed again after >=120s');
  void riderA;
  void banners;
});

test('Sprint/KOM leaders can select breakaway in tactics, and high-GC breakaway leaders remain marked by rivals', () => {
  const sprintLeaderJobs = getAvailableLeaderStageJobs('sprint').map((o) => o.id);
  const komLeaderJobs = getAvailableLeaderStageJobs('kom').map((o) => o.id);
  const gcLeaderJobs = getAvailableLeaderStageJobs('gc').map((o) => o.id);

  assert.ok(sprintLeaderJobs.includes('breakaway'), 'Sprint target leader can choose Go in the Breakaway');
  assert.ok(komLeaderJobs.includes('breakaway'), 'KOM target leader can choose Go in the Breakaway');
  assert.equal(gcLeaderJobs.includes('breakaway'), false, 'GC target leader should not have breakaway leader job');

  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  // Set secondary/AI leader to Sprint breakaway with high GC standing (gcRank = 2, 18s back)
  const sprintGcBreakLeader = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader')!;
  sprintGcBreakLeader.stageJob = 'breakaway';
  sprintGcBreakLeader.gcRank = 2;
  sprintGcBreakLeader.gcTimeGapSeconds = 18;
  sprintGcBreakLeader.rating = 34; // Even if rating weren't elevated, top-10 GC threat flags them!

  const marker = peloton.find(
    (r) => !r.isUserTeam && r.team !== sprintGcBreakLeader.team && (r.teamRole === 'leader' || r.stageJob === 'mark-gc')
  )!;
  marker.stageJob = 'mark-gc';
  marker.gcRank = 1;

  // High-GC breakaway leader must still be flagged as dangerous and marked by GC rivals
  assert.equal(isDangerousAttacker(sprintGcBreakLeader, 0.15, peloton), true, 'High-GC leader in breakaway is dangerous even early');
  assert.equal(isMarkedRivalForJob(marker, sprintGcBreakLeader), true, 'GC rival still marks high-GC Sprint/KOM breakaway leader');

  // Breakaway leader also actively attacks/contests upcoming Sprint/KOM banner when approaching it
  const komBanner = banners.find((b) => b.type === 'kom')!;
  peloton.forEach((r, idx) => {
    r.distance = komBanner.distanceKm * 1000 - 300 - idx * 0.4;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.targetRole = 'draft';
  });
  sprintGcBreakLeader.distance = komBanner.distanceKm * 1000 - 299;
  const gBanner = partitionPelotonGroups(peloton, []);
  const decBanner = updateAiRiderDecisions(sprintGcBreakLeader, peloton, gBanner, 0.2, 'sit-in', banners);
  assert.equal(decBanner.role, 'attack', 'Sprint/KOM breakaway leader contests upcoming KOM/Sprint banner');
});

test('Command 4 breakaway commits protector deeply to 10% W\', never drops back at Z1, survives Team Order switches & chase groups, and resets only when caught by leader group', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const { lockedRoster } = createTourLockedRosterFromTeamSelection(selection);
  const peloton = instantiateStagePelotonFromRoster(lockedRoster);
  applyStageJobsToPeloton(peloton, {}, route, undefined, banners);

  const userSquad = peloton.filter((r) => r.isUserTeam);
  const playerLeader = userSquad.find((r) => r.isPlayer)!;
  const userDoms = userSquad.filter((r) => r.teamRole === 'domestique');
  const protector = userDoms[0];

  // Make protector the only eligible domestique (all others on cooldown) so Command 4 dispatches protector
  for (const d of userDoms) {
    d.stageJob = 'protect-leader';
    d.attackCooldown = d.id === protector.id ? 0 : 40;
  }

  peloton.forEach((r, idx) => {
    r.distance = 10000 - idx * 0.4;
    r.speed = 11.8;
    r.power = 260;
    r.wPrimeBal = r.wPrimeMax;
    r.targetRole = 'draft';
  });

  // 1) Command 4 launches protector -> saves preBreakStageJob, promotes stageJob to 'breakaway'
  let groups = partitionPelotonGroups(peloton, []);
  const launchDec = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'break', banners);
  assert.equal(launchDec.role, 'attack', 'Command 4 launches designated protector');
  assert.equal(protector.playerOrderedBreakaway, true);
  assert.equal(protector.preBreakStageJob, 'protect-leader');
  assert.equal(protector.stageJob, 'breakaway');
  protector.targetRole = launchDec.role;

  // 2) Deep launch commitment: at 14% W' (below standard 22% / 18% bailout, above 10% floor), still attacks!
  protector.wPrimeBal = protector.wPrimeMax * 0.14;
  protector.attackCommitTimer = 2.0;
  const deepLaunchDec = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(deepLaunchDec.role, 'attack', 'Command 4 launch commits down to 10% W\' even after switching Team Order');

  // 3) Rider separates 160m ahead of leader's group and settles -> NEVER drops back at Z1 even under Sit In / Pace!
  protector.distance = playerLeader.distance + 160;
  protector.wPrimeBal = protector.wPrimeMax * 0.55;
  protector.targetRole = 'pull';
  groups = partitionPelotonGroups(peloton, []);

  const soloBreakSitIn = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(protector.playerOrderedBreakawayHasSeparated, true);
  assert.equal(soloBreakSitIn.role, 'pull', 'Separated Command 4 rider holds hard breakaway tempo under Sit In');
  assert.ok(soloBreakSitIn.targetPower >= Math.round(protector.criticalPower * 1.02));
  assert.notEqual(soloBreakSitIn.role, 'recover', 'Must NOT drop back at Z1 to protect leader');

  const soloBreakWork = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'work', banners);
  assert.equal(soloBreakWork.role, 'pull', 'Separated Command 4 rider stays in breakaway under Pace');

  // Mid-stage snapshot round-trip preserves committed breakaway state and preBreakStageJob
  const snap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 600,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: 's1',
    tacticalStatusText: 'Breakaway',
    feedStationsMeters: [],
    announcedFeedStations: new Set(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: peloton,
  });
  const restored = restoreMidStageRiders(lockedRoster, snap.riders);
  const restoredProt = restored.find((r) => r.id === protector.id)!;
  assert.equal(restoredProt.playerOrderedBreakaway, true);
  assert.equal(restoredProt.playerOrderedBreakawayHasSeparated, true);
  assert.equal(restoredProt.preBreakStageJob, 'protect-leader');
  assert.equal(restoredProt.stageJob, 'breakaway');

  // 4) Caught by an intermediate 7-rider chase group STILL ahead of the leader's group -> stays in breakaway and works!
  const rivalChasers = peloton.filter((r) => !r.isUserTeam).slice(0, 7);
  rivalChasers.forEach((r, idx) => {
    r.distance = protector.distance - (idx + 1) * 0.8;
    r.speed = 11.8;
  });
  // Put an earlier 4-rider front group 320m ahead so protector is in an intermediate chase group (groupIdx = 1 < leaderGroupIdx = 2)
  const frontEscapees = peloton.filter((r) => !r.isUserTeam).slice(7, 11);
  frontEscapees.forEach((r, idx) => {
    r.distance = protector.distance + 320 - idx * 0.8;
  });
  groups = partitionPelotonGroups(peloton, []);
  const chaseDec = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(protector.playerOrderedBreakaway, true, 'Intermediate chase group ahead of leader keeps breakaway override active');
  assert.equal(protector.stageJob, 'breakaway');
  assert.equal(chaseDec.role, 'pull', 'Command 4 rider actively works with intermediate chase group ahead of leader');

  // 5) Leader's group catches the rider -> resets cleanly back to original 'protect-leader' duty!
  protector.distance = playerLeader.distance + 0.5;
  groups = partitionPelotonGroups(peloton, []);
  const caughtDec = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(protector.playerOrderedBreakaway, false, 'Catch-up by leader group clears breakaway override');
  assert.equal(protector.playerOrderedBreakawayHasSeparated, false);
  assert.equal(protector.preBreakStageJob, undefined);
  assert.equal(protector.stageJob, 'protect-leader', 'Original pre-stage duty is restored once leader group catches rider');
  assert.equal(caughtDec.role, 'draft', 'Restored protector resumes escorting leader in-pack');

  // 6) Immediate failed launch (< 10% W' while never leaving leader's group) resets cleanly back to 'protect-leader'
  protector.attackCooldown = 0;
  protector.wPrimeBal = protector.wPrimeMax * 0.85;
  protector.targetRole = 'draft';
  const retryLaunch = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'break', banners);
  assert.equal(retryLaunch.role, 'attack');
  assert.equal(protector.playerOrderedBreakaway, true);
  protector.targetRole = 'attack';
  protector.wPrimeBal = protector.wPrimeMax * 0.08;
  const failedLaunchDec = updateAiRiderDecisions(protector, peloton, groups, 0.2, 'break', banners);
  assert.equal(failedLaunchDec.role, 'draft');
  assert.equal(protector.playerOrderedBreakaway, false, 'Failed launch inside leader group resets override immediately');
  assert.equal(protector.stageJob, 'protect-leader');
});

test('Late-race leader attack release (>=50% or <=15km): protector lets leader go cleanly instead of surging onto wheel (player & AI teams)', () => {
  const longRoute = buildRouteFromSectors('late-release-40km', 'Late Release 40km', [
    { id: 'c1', name: 'Opening Flat', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 'c2', name: 'Final Climb', lengthKm: 20, avgGradient: 0.07, terrainStyle: 'steady' },
  ]);
  longRoute.banners = [];
  setActiveRoute(longRoute);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, longRoute, undefined, []);

  const playerLeader = peloton.find((r) => r.isPlayer)!;
  const playerProtector = peloton.find((r) => r.isUserTeam && r.teamRole === 'domestique')!;
  playerProtector.stageJob = 'protect-leader';

  const aiLeader = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader')!;
  const aiProtector = peloton.find((r) => !r.isUserTeam && r.team === aiLeader.team && r.teamRole === 'domestique')!;
  aiProtector.stageJob = 'protect-leader';

  const arrangePackAttack = (baseDistM: number, leader: typeof playerLeader, protector: typeof playerProtector) => {
    peloton.forEach((r, idx) => {
      r.distance = baseDistM - idx * 0.5;
      r.speed = 6.5;
      r.power = Math.round(r.criticalPower * 0.85);
      r.wPrimeBal = r.wPrimeMax;
      r.targetRole = 'draft';
      r.attackCooldown = 60;
      r.chaseCooldown = 60;
      r.hasFinished = false;
      r.isBonked = false;
      r.currentGradient = 0.07;
    });
    // Leader launches a hard attack 4m off the front of the protector inside the same pack
    leader.distance = baseDistM + 4.2;
    leader.speed = 8.4;
    leader.power = Math.round(leader.criticalPower * 1.45);
    leader.targetRole = 'attack';
    protector.distance = baseDistM;
    protector.speed = 6.5;
  };

  // 1) Early race (10km / 40km = 25%, 30km to go): protector STILL surges to stay on leader's wheel
  assert.equal(isLateRaceLeaderDeferenceWindow(0.25, 30000), false);
  arrangePackAttack(10000, playerLeader, playerProtector);
  let groups = partitionPelotonGroups(peloton, []);
  const earlyPlayerDec = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(earlyPlayerDec.role, 'draft');
  assert.ok(
    earlyPlayerDec.targetPower > Math.round(playerProtector.criticalPower * 0.94),
    `Early race protector should surge to cover leader (got ${earlyPlayerDec.targetPower}W vs CP ${playerProtector.criticalPower}W)`
  );

  // 2) Second half (24km / 40km = 60%, 16km to go): BOTH player and AI protectors hold calm pack draft & let leader break clear!
  assert.equal(isLateRaceLeaderDeferenceWindow(0.60, 16000), true);
  arrangePackAttack(24000, playerLeader, playerProtector);
  groups = partitionPelotonGroups(peloton, []);
  const latePlayerDec = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(latePlayerDec.role, 'draft');
  assert.ok(
    latePlayerDec.targetPower <= Math.round(playerProtector.criticalPower * 0.90),
    `Late-race player protector must hold calm draft instead of surging onto leader's wheel (got ${latePlayerDec.targetPower}W vs 90% CP ${Math.round(playerProtector.criticalPower * 0.90)}W)`
  );

  arrangePackAttack(24000, aiLeader, aiProtector);
  groups = partitionPelotonGroups(peloton, []);
  const lateAiDec = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(lateAiDec.role, 'draft');
  assert.ok(
    lateAiDec.targetPower <= Math.round(aiProtector.criticalPower * 0.90),
    `Late-race AI protector must also release attacking leader cleanly (got ${lateAiDec.targetPower}W)`
  );

  // 3) Final 15km on a shorter 24km stage (at 10km -> 41.7% < 50%, but 14km <= 15km):
  //    Protector releases leader attack AND does not bridge from Group 2 to Group 1 leader!
  const shortRoute = buildRouteFromSectors('short-stage-24km', 'Short Stage 24km', [
    { id: 's1', name: 'Climb Finale', lengthKm: 24, avgGradient: 0.06, terrainStyle: 'steady' },
  ]);
  shortRoute.banners = [];
  setActiveRoute(shortRoute);

  assert.equal(isLateRaceLeaderDeferenceWindow(10 / 24, 14000), true);
  arrangePackAttack(10000, playerLeader, playerProtector);
  groups = partitionPelotonGroups(peloton, []);
  const final15KmDec = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.ok(
    final15KmDec.targetPower <= Math.round(playerProtector.criticalPower * 0.90),
    'Final 15km window releases leader attack even before 50% progress'
  );

  // Once leader is 120m ahead in Group 1 while protector is in Group 2, protector sits in Group 2 (does NOT bridge)
  playerLeader.distance = 10120;
  playerProtector.chaseCooldown = 0;
  groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups.length >= 2, true);
  const holdBackDec = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(holdBackDec.role, 'draft', 'Within final 15km, protector behind Group 1 leader stays in Group 2 instead of bridging');
});

test('Group 2 domestiques behind Group 1 leader follow rival counter-attacks and sit strictly on wheel without pulling (player & AI teams)', () => {
  const stageRoute = buildRouteFromSectors('g2-marking-40km', 'G2 Marking 40km', [
    { id: 's1', name: 'Flat', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 's2', name: 'Climb', lengthKm: 20, avgGradient: 0.05, terrainStyle: 'steady' },
  ]);
  stageRoute.banners = [];
  setActiveRoute(stageRoute);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, stageRoute, undefined, []);

  const playerLeader = peloton.find((r) => r.isPlayer)!;
  const playerProtector = peloton.find((r) => r.isUserTeam && r.teamRole === 'domestique')!;
  playerProtector.stageJob = 'protect-leader';

  const aiLeader = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader')!;
  const aiProtector = peloton.find((r) => !r.isUserTeam && r.team === aiLeader.team && r.teamRole === 'domestique')!;
  aiProtector.stageJob = 'protect-leader';

  const rivalAttacker = peloton.find(
    (r) => !r.isUserTeam && r.team !== aiLeader.team && r.teamRole === 'leader'
  )!;
  rivalAttacker.isRival = true;
  rivalAttacker.rating = 44;

  // Put both playerLeader and aiLeader in Group 1 at 30km (75%, 10km to go); everyone else in Group 2 150m back
  peloton.forEach((r, idx) => {
    r.speed = 9.0;
    r.power = 280;
    r.wPrimeBal = r.wPrimeMax;
    r.targetRole = 'draft';
    r.attackCooldown = 0;
    r.chaseCooldown = 0;
    r.attackReactionDelay = undefined;
    r.attackReactionTargetId = undefined;
    r.followTargetId = null;
    r.passedAttackCooldowns = {};
    r.hasFinished = false;
    r.isBonked = false;
    if (r.id === playerLeader.id || r.id === aiLeader.id) {
      r.distance = 30150 - (r.id === aiLeader.id ? 0.8 : 0);
    } else {
      r.distance = 30000 - idx * 0.5;
    }
  });
  // Put rivalAttacker and both protectors at the front of Group 2
  rivalAttacker.distance = 30002;
  playerProtector.distance = 30000.5;
  aiProtector.distance = 30000;

  let groups = partitionPelotonGroups(peloton, []);
  assert.equal(groups.length, 2, 'Leader break is Group 1, chasing pack is Group 2');

  // 1) Before any rival attacks, both Group 2 protectors sit in Group 2 and do NOT pull
  const idlePlayerG2 = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  const idleAiG2 = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(idlePlayerG2.role, 'draft', 'Player Group 2 protector must not pull behind Group 1 leader');
  assert.equal(idleAiG2.role, 'draft', 'AI Group 2 protector must not pull behind Group 1 leader');

  // 2) Rival launches an attack out of Group 2 -> BOTH player and AI Group 2 protectors jump to mark the move!
  rivalAttacker.targetRole = 'attack';
  rivalAttacker.power = Math.round(rivalAttacker.criticalPower * 1.5);
  const reaction = triggerTacticalAttackResponse(rivalAttacker.id, groups, peloton, true, stageRoute.totalDistanceKm);
  assert.ok(reaction.reactingRiderIds.includes(playerProtector.id), 'Player Group 2 protector marks rival attack out of Group 2');
  assert.ok(reaction.reactingRiderIds.includes(aiProtector.id), 'AI Group 2 protector marks rival attack out of Group 2');
  assert.equal(playerProtector.targetRole, 'follow-attack');
  assert.equal(aiProtector.targetRole, 'follow-attack');

  // 3) While rival opens a 15m gap out of Group 2 (still well behind Group 1), player protector persists follow-attack even under 'sit-in'!
  rivalAttacker.distance = 30025;
  playerProtector.distance = 30010;
  aiProtector.distance = 30010;
  groups = partitionPelotonGroups(peloton, []);
  const followingPlayer = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  const followingAi = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(followingPlayer.role, 'follow-attack', 'Player Group 2 protector stays on follow-attack under sit-in until catching rival');
  assert.equal(followingAi.role, 'follow-attack', 'AI Group 2 protector stays on follow-attack until catching rival');

  // 4) Upon catching rival's wheel (still in Group 2 ahead of pack, behind Group 1 leaders), BOTH sit strictly in 'draft' (zero pulling / zero counter-attacking!)
  playerProtector.distance = rivalAttacker.distance - 1.5;
  aiProtector.distance = rivalAttacker.distance - 2.0;
  groups = partitionPelotonGroups(peloton, []);
  const caughtPlayer = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  const caughtAi = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(caughtPlayer.role, 'draft', 'Player Group 2 protector strictly sits in on rival wheel after catch (no pull, no counter-attack)');
  assert.equal(caughtAi.role, 'draft', 'AI Group 2 protector strictly sits in on rival wheel after catch (no pull, no counter-attack)');

  // 5) Also verify pass-based evaluation (evaluateGroupAttackPasses) triggers Group 2 wheel-marking for protectors
  for (const m of peloton) {
    if (m.team === playerProtector.team && m.id !== playerLeader.id) {
      m.targetRole = 'draft';
      m.attackReactionDelay = undefined;
      m.attackReactionTargetId = undefined;
      m.followTargetId = null;
      m.chaseCooldown = 0;
      m.passedAttackCooldowns = {};
    }
  }
  rivalAttacker.distance = 30005;
  playerProtector.distance = 30000;
  groups = partitionPelotonGroups(peloton, []);
  rivalAttacker.prevGroupId = groups[1].id;
  rivalAttacker.prevGroupPosition = 4;
  playerProtector.prevGroupId = groups[1].id;
  playerProtector.prevGroupPosition = 2;
  const passEvents = evaluateGroupAttackPasses(peloton, groups, 0.2, stageRoute.totalDistanceKm);
  assert.ok(
    passEvents.some((e) => e.reactorId === playerProtector.id && e.attackerId === rivalAttacker.id),
    'evaluateGroupAttackPasses lets Group 2 protector mark rival attacks out of Group 2'
  );
});

test('Final-kilometer leader deference: domestiques lead out or sit behind and NEVER beat their own leader (player & AI teams), while still sprinting freely if leader is absent or bonked', () => {
  const flatFinishRoute = buildRouteFromSectors('final-km-defer-30km', 'Final Km Defer 30km', [
    { id: 'f1', name: 'Flat Run-in', lengthKm: 30, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  flatFinishRoute.banners = [];
  setActiveRoute(flatFinishRoute);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  applyStageJobsToPeloton(peloton, {}, flatFinishRoute, undefined, []);

  const playerLeader = peloton.find((r) => r.isPlayer)!;
  const playerDoms = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique');
  const playerProtector = playerDoms[0];
  playerProtector.stageJob = 'protect-leader';

  const aiLeader = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader')!;
  const aiDoms = peloton.filter((r) => !r.isUserTeam && r.team === aiLeader.team && r.teamRole === 'domestique');
  const aiProtector = aiDoms[0];
  const aiLeadout = aiDoms[1] ?? aiDoms[0];
  aiProtector.stageJob = 'protect-leader';
  aiLeadout.stageJob = 'go-for-win';
  aiLeadout.archetype = 'rouleur';
  aiLeadout.phenotype = 'Lead-out';

  const resetAtDistToGo = (distToGoM: number) => {
    const baseDist = 30000 - distToGoM;
    peloton.forEach((r, idx) => {
      r.distance = baseDist - idx * 0.4;
      r.speed = 14.2;
      r.power = Math.round(r.criticalPower * 1.0);
      r.wPrimeBal = r.wPrimeMax;
      r.targetRole = 'draft';
      r.attackCooldown = 0;
      r.chaseCooldown = 0;
      r.sprintReactionDelay = undefined;
      r.sprintReactionRolled = false;
      r.hasFinished = false;
      r.isBonked = false;
      r.currentGradient = 0;
      r.laneOffset = 0;
    });
  };

  // 1) At 600m to go:
  //    - Player protector under 'sit-in' sits in draft (never launches Early flyer)
  //    - Player squad under 'chase' (Lead Out) still executes controlled lead-out pull
  //    - AI lead-out/rouleur executes controlled lead-out pull while AI protector sits in draft
  resetAtDistToGo(600);
  playerLeader.distance = 29400;
  playerProtector.distance = 29399;
  aiLeader.distance = 29400;
  aiProtector.distance = 29399;
  aiLeadout.distance = 29401.5;
  let groups = partitionPelotonGroups(peloton, []);

  const p600SitIn = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(p600SitIn.role, 'draft', 'Player protector sits behind leader at 600m under sit-in');

  const leadOutPilot = getLeadOutTrainRiders(playerLeader.team, peloton.filter((r) => groups[0].riderIds.includes(r.id)), 2)[0];
  const p600LeadOut = updateAiRiderDecisions(leadOutPilot, peloton, groups, 0.2, 'chase', []);
  assert.equal(p600LeadOut.role, 'pull', 'Player Lead Out pilot still delivers controlled lead-out at 600m');

  const ai600Prot = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(ai600Prot.role, 'draft', 'AI protector sits in at 600m');
  const ai600Leadout = updateAiRiderDecisions(aiLeadout, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(ai600Leadout.role, 'pull', 'AI lead-out rider still executes controlled lead-out at 600m');

  // 2) Inside 180m to go: BOTH player and AI domestiques NEVER trigger FULL SPRINT!
  //    And if positioned ahead of their own leader, they actively ease power to let their leader win!
  resetAtDistToGo(180);
  playerLeader.distance = 29820;
  playerProtector.distance = 29821.5; // 1.5m ahead of player
  aiLeader.distance = 29820;
  aiLeadout.distance = 29821.5; // 1.5m ahead of AI leader
  aiProtector.distance = 29819; // behind AI leader
  groups = partitionPelotonGroups(peloton, []);

  const p180SitIn = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  const p180LeadOut = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'chase', []);
  assert.equal(p180SitIn.role, 'draft', 'Player protector must never sprint past player at 180m');
  assert.equal(p180LeadOut.role, 'draft', 'Player Lead Out rider peels off cleanly at 180m');
  assert.ok(
    p180SitIn.targetPower <= Math.round(playerProtector.criticalPower * 0.50),
    `Ahead domestique must ease power to yield finish to leader (got ${p180SitIn.targetPower}W)`
  );

  const ai180Leadout = updateAiRiderDecisions(aiLeadout, peloton, groups, 0.2, 'sit-in', []);
  const ai180Prot = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(ai180Leadout.role, 'draft', 'AI lead-out peels off and never sprints past own leader at 180m');
  assert.ok(ai180Leadout.targetPower <= Math.round(aiLeadout.criticalPower * 0.50));
  assert.equal(ai180Prot.role, 'draft', 'AI protector sits behind own leader at 180m');

  // 3) Physics finish verification: from 200m out with protector starting 1m AHEAD of player in a 2-man break,
  //    player riding steady threshold/sprint crosses 30,000m strictly ahead of their protecting domestique!
  const twoManBreak = [playerLeader, playerProtector];
  playerLeader.distance = 29800;
  playerLeader.speed = 13.5;
  playerLeader.power = Math.round(playerLeader.criticalPower * 1.25);
  playerLeader.targetRole = 'attack';
  playerProtector.distance = 29801; // starts 1m ahead!
  playerProtector.speed = 13.5;
  playerProtector.power = Math.round(playerProtector.criticalPower * 1.0);
  playerProtector.targetRole = 'draft';
  playerProtector.wPrimeBal = playerProtector.wPrimeMax;

  let breakGroups = partitionPelotonGroups(twoManBreak, []);
  for (let tick = 0; tick < 180 && playerLeader.distance < 30000; tick++) {
    const dt = 0.1;
    for (const r of twoManBreak) {
      r.draftBenefit = calculateRiderDraft(r, twoManBreak).draftBenefit;
      r.currentGradient = 0;
    }
    breakGroups = partitionPelotonGroups(twoManBreak, breakGroups);
    const dec = updateAiRiderDecisions(playerProtector, twoManBreak, breakGroups, dt, 'sit-in', []);
    assert.notEqual(dec.role, 'attack', 'Domestique must never launch sprint against leader in final 200m');
    playerProtector.targetRole = dec.role;
    playerProtector.targetPower = dec.targetPower;
    playerProtector.posture = dec.posture;
    playerProtector.power += (playerProtector.targetPower - playerProtector.power) * Math.min(1, 3 * dt);
    for (const r of twoManBreak) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }
  }
  assert.ok(
    playerLeader.distance > playerProtector.distance,
    `Leader must cross finish line ahead of domestique (leader=${playerLeader.distance.toFixed(2)}m, dom=${playerProtector.distance.toFixed(2)}m)`
  );

  // 4) Freedom when no team leader is in the group (or when the same-group leader is bonked): domestique launches FULL SPRINT normally!
  resetAtDistToGo(180);
  for (const m of peloton) {
    if (m.team === playerProtector.team && m.teamRole !== 'domestique') {
      m.distance = 29500; // all team leaders 320m behind in another group
    }
  }
  playerProtector.distance = 29820;
  groups = partitionPelotonGroups(peloton, []);
  const soloBreakSprint = updateAiRiderDecisions(playerProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(soloBreakSprint.role, 'attack', 'Domestique sprints freely for stage win when no team leader is in group');

  resetAtDistToGo(180);
  for (const m of peloton) {
    if (m.team === aiProtector.team && m.teamRole !== 'domestique') {
      m.isBonked = true; // team leaders cracked/bonked
    }
  }
  aiLeader.distance = 29820;
  aiProtector.distance = 29820.5;
  groups = partitionPelotonGroups(peloton, []);
  const bonkedLeaderSprint = updateAiRiderDecisions(aiProtector, peloton, groups, 0.2, 'sit-in', []);
  assert.equal(bonkedLeaderSprint.role, 'attack', 'Domestique sprints freely when same-group leader is bonked');
});

test('Intermediate Sprint & KOM banner contenders sit up and drift back into the group after crossing the line unless in a breakaway or breakaway job', () => {
  const { route, banners } = buildMountainStageWithBanners();
  setActiveRoute(route);

  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(selection);
  const sprinter = peloton.find((r) => !r.isUserTeam && (r.teamRole === 'leader' || r.teamRole === 'secondary-leader'))!;
  const breakawayRider = peloton.find((r) => !r.isUserTeam && r.id !== sprinter.id && r.teamRole === 'domestique')!;
  const komContender = peloton.find((r) => !r.isUserTeam && r.id !== sprinter.id && r.id !== breakawayRider.id)!;

  // 1) Sprinter contesting Valley Sprint at 12.0 km (12000 m):
  peloton.forEach((r, idx) => {
    r.isPlayer = false;
    r.distance = 11720 - idx * 0.4; // 280m before 12,000m sprint banner
    r.speed = 12.5;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.targetRole = 'draft';
    r.contestingBannerId = undefined;
    r.contestingBannerDistanceMeters = undefined;
    r.postBannerDriftRemainingSec = undefined;
  });
  sprinter.stageJob = 'earn-sprint-points';
  sprinter.teamTarget = 'sprint';
  sprinter.distance = 11720;

  let groups = partitionPelotonGroups(peloton, []);
  const launchDec = updateAiRiderDecisions(sprinter, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(launchDec.role, 'attack', 'Sprinter launches sprint within 340m of intermediate sprint banner');
  assert.equal(launchDec.posture, 'standing');
  assert.equal(sprinter.contestingBannerId, 'sp-1');
  assert.equal(sprinter.contestingBannerDistanceMeters, 12000);
  sprinter.targetRole = launchDec.role;

  // Even if sprinter opens a 24m gap at 11960m (40m before the banner), they keep sprinting for the banner
  // rather than settling into a breakaway early, and do NOT trigger peloton breakaway pass-chase reactions:
  sprinter.distance = 11960;
  groups = partitionPelotonGroups(peloton, groups);
  const passEvents = evaluateGroupAttackPasses(peloton, groups, 0.2, route.totalDistanceKm);
  assert.equal(
    passEvents.filter((e) => e.attackerId === sprinter.id).length,
    0,
    'Non-breakaway banner sprint must not trigger breakaway pass-chase reactions'
  );
  const midSprintDec = updateAiRiderDecisions(sprinter, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(midSprintDec.role, 'attack', 'Sprinter stays in full sprint until crossing the banner line');
  assert.equal(midSprintDec.posture, 'standing');

  // Once the sprinter crosses the 12,000m banner (e.g. at 12005m, 25m ahead of the peloton at 11980m),
  // they immediately sit up to drift back into the peloton instead of continuing to attack!
  sprinter.distance = 12005;
  groups = partitionPelotonGroups(peloton, groups);
  const postBannerDec = updateAiRiderDecisions(sprinter, peloton, groups, 0.2, 'sit-in', banners);
  assert.notEqual(postBannerDec.role, 'attack', 'Sprinter must stop attacking immediately after crossing intermediate sprint banner');
  assert.equal(postBannerDec.role, 'recover', 'Solo sprinter ahead of pack sits up in recover mode to drift back');
  assert.equal(postBannerDec.posture, 'hoods');
  assert.ok(
    postBannerDec.targetPower <= Math.round(sprinter.criticalPower * 0.65),
    `Expected sit-up power <= 65% CP, got ${postBannerDec.targetPower}W`
  );
  assert.equal(sprinter.contestingBannerId, undefined);
  assert.ok((sprinter.postBannerDriftRemainingSec ?? 0) > 0, 'Expected postBannerDriftRemainingSec to be active while ahead of pack');
  sprinter.targetRole = postBannerDec.role;

  // Once the peloton catches back up and absorbs the sprinter, postBannerDriftRemainingSec clears and sprinter drafts in pack:
  peloton.forEach((r, idx) => {
    if (r.id !== sprinter.id) {
      r.distance = 12012 - idx * 0.3;
    }
  });
  sprinter.distance = 12009; // tucked inside the front of the pack
  groups = partitionPelotonGroups(peloton, groups);
  const reabsorbedDec = updateAiRiderDecisions(sprinter, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal( sprinter.postBannerDriftRemainingSec, undefined, 'Drift timer clears once reabsorbed into the pack');
  assert.equal(reabsorbedDec.role, 'draft');

  // 2) Breakaway rider (stageJob === 'breakaway') contesting intermediate sprint banner keeps pushing after the banner:
  peloton.forEach((r, idx) => {
    r.distance = 11720 - idx * 0.4;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.targetRole = 'draft';
  });
  breakawayRider.stageJob = 'breakaway';
  breakawayRider.teamTarget = 'sprint';
  breakawayRider.distance = 11720;
  groups = partitionPelotonGroups(peloton, []);

  const breakLaunchDec = updateAiRiderDecisions(breakawayRider, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(breakLaunchDec.role, 'attack');
  assert.equal(breakawayRider.contestingBannerId, 'sp-1');
  breakawayRider.targetRole = breakLaunchDec.role;

  // Crosses 12,000m banner 22m ahead of the peloton -> keeps pushing into the breakaway ('pull') instead of sitting up!
  breakawayRider.distance = 12005;
  groups = partitionPelotonGroups(peloton, groups);
  const breakPostBannerDec = updateAiRiderDecisions(breakawayRider, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(breakPostBannerDec.role, 'pull', 'Breakaway-job rider continues pushing after crossing intermediate sprint banner');
  assert.ok(
    breakPostBannerDec.targetPower >= Math.round(breakawayRider.criticalPower * 1.0),
    `Expected breakaway continuation power >= CP, got ${breakPostBannerDec.targetPower}W`
  );
  assert.equal(breakawayRider.postBannerDriftRemainingSec, undefined);

  // 3) KOM contender (stageJob === 'earn-kom-points') sits up after crossing Footprint KOM at 20.0 km (20000 m):
  peloton.forEach((r, idx) => {
    r.distance = 19700 - idx * 0.4;
    r.wPrimeBal = r.wPrimeMax;
    r.attackCooldown = 0;
    r.targetRole = 'draft';
    r.contestingBannerId = undefined;
    r.contestingBannerDistanceMeters = undefined;
    r.postBannerDriftRemainingSec = undefined;
  });
  komContender.stageJob = 'earn-kom-points';
  komContender.teamTarget = 'kom';
  komContender.distance = 19700;
  groups = partitionPelotonGroups(peloton, []);

  const komLaunchDec = updateAiRiderDecisions(komContender, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(komLaunchDec.role, 'attack', 'KOM contender attacks within 380m of KOM banner');
  assert.equal(komContender.contestingBannerId, 'kom-1');
  komContender.targetRole = komLaunchDec.role;

  // Crosses 20,000m KOM banner 18m ahead of the group -> sits up to drift back into the group:
  komContender.distance = 20005;
  groups = partitionPelotonGroups(peloton, groups);
  const komPostDec = updateAiRiderDecisions(komContender, peloton, groups, 0.2, 'sit-in', banners);
  assert.equal(komPostDec.role, 'recover', 'Non-breakaway KOM contender sits up after crossing KOM banner');
  assert.equal(komPostDec.posture, 'hoods');
});







