import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDefaultStageRaceTeamSelection,
  createCustomTeamPeloton,
  getResolvedPlayerRiderIdInSelection,
  getSelectedPlayerRoleInSquad,
  setPlayerDomestiqueMode,
  setPlayerRiderInSelection,
} from './roster.ts';
import {
  createTourLockedRosterFromTeamSelection,
  instantiateStagePelotonFromRoster,
  syncStageRaceSaveWithTeamSelection,
} from './stageRace.ts';
import {
  analyzeStageProfile,
  assignDefaultJobsToSquad,
} from './stageTactics.ts';
import {
  evaluateBreakawayThreatForGroup,
  getControllingTeamsForGroup,
  partitionPelotonGroups,
  shouldTeamHoldFireForTeammateInBreakaway,
} from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import {
  createInitialAutonomousDsState,
  evaluatePlayerDomestiqueDsOrder,
  stepAutonomousDomestiqueDsOrder,
} from './domestiqueOrders.ts';
import { CourseBanner, CourseRoute, StageRaceSaveData } from './types.ts';

function makeFlatRoute(totalDistanceKm = 40): CourseRoute {
  return {
    id: 'test-flat',
    name: 'Test Flat Stage',
    description: 'Test flat route',
    totalDistanceKm,
    totalAscentMeters: 50,
    maxGradient: 1.0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Sector',
        startKm: 0,
        endKm: totalDistanceKm,
        avgGradient: 0.5,
        maxGradient: 1.0,
        description: 'Flat tarmac test sector',
        roadType: 'tarmac',
      },
    ],
  };
}

test('setPlayerDomestiqueMode and demoteLeaderSlotInSelection(0) allow player to ride as a Domestique while keeping AI L1 leader', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const initialPlayerId = getResolvedPlayerRiderIdInSelection(baseSelection);
  assert.equal(initialPlayerId, 'pro-tadej-poga-ar');
  assert.equal(getSelectedPlayerRoleInSquad(baseSelection), 'leader');

  // Switch player into Domestique Mode
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  assert.equal(getResolvedPlayerRiderIdInSelection(domSelection), 'pro-tadej-poga-ar');
  assert.equal(
    getSelectedPlayerRoleInSquad(domSelection),
    'domestique',
    'Player slot should now have role domestique'
  );
  assert.notEqual(
    domSelection.riderIds[0],
    'pro-tadej-poga-ar',
    'Slot 0 (L1) should now be held by a promoted AI teammate'
  );

  // Create peloton and verify player is marked isPlayer=true with teamRole='domestique'
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const playerRider = peloton.find((r) => r.isPlayer);
  assert.ok(playerRider, 'Peloton must contain a player rider');
  assert.equal(playerRider.teamRole, 'domestique', 'Player rider must be a domestique');
  assert.equal(playerRider.isUserTeam, true);

  const aiL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader');
  assert.ok(aiL1, 'User squad must still have an AI Primary Leader (L1)');
  assert.equal(aiL1.isPlayer, false);

  // Switching back to Leader Mode restores player to L1
  const leaderSelection = setPlayerDomestiqueMode(domSelection, false);
  assert.equal(getSelectedPlayerRoleInSquad(leaderSelection), 'leader');
  assert.equal(leaderSelection.riderIds[0], 'pro-tadej-poga-ar');
});

test('setPlayerRiderInSelection and syncStageRaceSaveWithTeamSelection allow picking any squad domestique as YOU in Stage Races', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domRiderId = baseSelection.riderIds[3]; // DOM slot
  const pickDomSelection = setPlayerRiderInSelection(baseSelection, domRiderId);

  assert.equal(getResolvedPlayerRiderIdInSelection(pickDomSelection), domRiderId);
  assert.equal(getSelectedPlayerRoleInSquad(pickDomSelection), 'domestique');

  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(baseSelection, 'mens');
  const mockSave: StageRaceSaveData = {
    version: 1,
    division: 'mens',
    phase: 'between-stages',
    difficulty: 'normal',
    updatedAt: Date.now(),
    playerRiderId: baseSelection.riderIds[0],
    teamSelection: baseSelection,
    tour: {
      id: 'test-tour',
      name: 'Test Tour',
      description: 'Test',
      stages: [],
    },
    currentStageIndex: 0,
    completedStages: [],
    lockedRoster,
    riderStats: initialStats,
  };

  const syncedSave = syncStageRaceSaveWithTeamSelection(mockSave, pickDomSelection);
  const stagePeloton = instantiateStagePelotonFromRoster(
    syncedSave.lockedRoster,
    syncedSave.riderStats,
    syncedSave.focusedRiderId
  );
  const activePlayer = stagePeloton.find((r) => r.isPlayer);
  assert.ok(activePlayer);
  assert.equal(activePlayer.teamRole, 'domestique');
});

test('evaluatePlayerDomestiqueDsOrder issues identical orders to AI domestique tactics across key race situations', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(40);
  const profile = analyzeStageProfile(route);

  const userSquad = peloton.filter((r) => r.isUserTeam);
  const defaultJobs = assignDefaultJobsToSquad(userSquad, route);
  for (const r of peloton) {
    if (defaultJobs[r.id]) {
      r.stageJob = defaultJobs[r.id];
    }
  }

  const player = peloton.find((r) => r.isPlayer)!;
  const aiL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  assert.equal(player.teamRole, 'domestique');

  // 1. Protect L1 in same group -> Shield & Escort L1
  player.stageJob = 'protect-leader';
  for (const r of peloton) {
    r.distance = 5000;
    r.speed = 11.5;
  }
  let groups = partitionPelotonGroups(peloton);
  let order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'protect-escort');
  assert.equal(order.targetRole, 'draft');
  assert.equal(order.showWattMeter, false, 'Shield & Escort is a visual task with no watt meter');
  assert.match(order.directiveTitle, /SHIELD & ESCORT L1/);
  assert.doesNotMatch(order.message, /\bZ[1-6]\b/, 'Visual Shield & Escort message should be feel-based without zone callouts');

  // 2. Protector stranded in group AHEAD of L1 outside final 800m -> Drop-Back order (feel-based, no watt meter)
  player.distance = 8500;
  aiL1.distance = 8100;
  for (const r of peloton) {
    if (r.id !== player.id && r.id !== aiL1.id) {
      r.distance = r.bib % 2 === 0 ? 8500 : 8100;
    }
  }
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'drop-back-protector');
  assert.equal(order.targetRole, 'recover');
  assert.equal(order.showWattMeter, false, 'Drop-back is a visual task with no watt meter');
  assert.equal(order.urgency, 'urgent');
  assert.doesNotMatch(order.directiveTitle, /\bZ[1-6]\b/);
  assert.doesNotMatch(order.roleBadge, /\bZ[1-6]\b/);
  assert.doesNotMatch(order.message, /\bZ[1-6]\b/);

  // Verify AI decision engine gives the exact same 'recover' role when player is not trainer-controlled
  player.isTrainerControlled = false;
  const aiDecision = updateAiRiderDecisions(player, peloton, groups, 0.5, 'sit-in', []);
  assert.equal(aiDecision.role, 'recover', 'AI decision engine also drops player domestique back in Z1');

  // 3. Protector split BEHIND L1's group -> Bridge up to L1 (reactive visual task, no watt meter)
  for (const r of peloton) {
    r.distance = 12000;
  }
  player.distance = 11700;
  // Add a companion with player so player is in Group 2
  const companion = peloton.find((r) => !r.isUserTeam)!;
  companion.distance = 11700;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'bridge-to-leader');
  assert.equal(order.targetRole, 'bridge');
  assert.equal(order.showWattMeter, false, 'Bridging is feel/gap-based with no watt meter');
  assert.doesNotMatch(order.message, /\bZ[1-6]\b/);

  // 4. Breakaway stage job in unified peloton -> Attack to form breakaway (reactive, no watt meter)
  for (const r of peloton) {
    r.distance = 10000;
  }
  player.stageJob = 'breakaway';
  player.wPrimeBal = player.wPrimeMax;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'breakaway-launch');
  assert.equal(order.targetRole, 'attack');
  assert.equal(order.showWattMeter, false, 'Breakaway attack launch is feel-based with no watt meter');
  assert.doesNotMatch(order.message, /\bZ[1-6]\b/);

  // 5. Mark GC stage job when top rival attacks -> Follow Attack (reactive, no watt meter)
  player.stageJob = 'mark-gc';
  const topRival = peloton
    .filter((r) => !r.isUserTeam && r.teamRole === 'leader')
    .sort((a, b) => (b.rating || 0) - (a.rating || 0))[0]!;
  topRival.gcRank = 1;
  topRival.targetRole = 'attack';
  topRival.power = topRival.criticalPower * 1.45;
  topRival.distance = player.distance + 4;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'mark-rival-attack');
  assert.equal(order.targetRole, 'follow-attack');
  assert.equal(order.showWattMeter, false, 'Following an attack is reactive with no watt meter');
  assert.doesNotMatch(order.message, /\bZ[1-6]\b/);

  // 6. Active Sprint/Mountain Train slot -> Train Pilot / Train Slot directive (watt-based)
  topRival.targetRole = 'draft';
  topRival.power = topRival.criticalPower * 0.75;
  player.stageJob = 'protect-leader';
  player.sprintTrainStatus = 'IN_TRAIN';
  player.sprintTrainMode = 'sprint';
  player.sprintTrainPhase = 'PULLING';
  player.sprintTrainSlotIndex = 0;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'control',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'train-pilot', `Expected train-pilot order, got ${order.id}`);
  assert.equal(order.showWattMeter, true, 'Train pilot should display watt meter');
  assert.match(order.message, /\bZ[1-6]\b/, 'Watt-based train pilot directive should retain zone hint');

  // Clear train state and verify unified [3] Chase with no breakaway ahead settles cleanly
  player.sprintTrainStatus = 'IDLE';
  player.sprintTrainMode = null;
  player.sprintTrainPhase = null;
  player.sprintTrainSlotIndex = null;
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'chase',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'chase-caught-settle', `Expected chase-caught-settle when no group ahead, got ${order.id}`);
  assert.equal(order.showWattMeter, true);

  // 7. Unified [2] Control Order ('control' / legacy 'work') -> Front pull or control queue (watt-based)
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'control',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.ok(
    order.id === 'control-pull-front' ||
      order.id === 'control-mtn-tempo' ||
      order.id === 'control-gatekeep-pull' ||
      order.id === 'control-queue' ||
      order.id === 'control-rotating-off',
    `Expected unified control pull order, got ${order.id}`
  );
  assert.equal(order.showWattMeter, true, 'Unified Control pulls should enable the watt target meter');
  assert.match(order.message, /\bZ[1-6]\b/, 'Watt-based Control pull should retain zone hint');
});

test('evaluateBreakawayThreatForGroup tightens leash smoothly by distance remaining and breakaway threat', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');

  const rivalDoms = peloton.filter((r) => !r.isUserTeam && r.teamRole === 'domestique');
  const lowRatedDom = [...rivalDoms].sort((a, b) => (a.rating ?? 0) - (b.rating ?? 0))[0]!;
  const topLeader = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader')!;
  topLeader.gcRank = 1;

  const setPackAt = (pelotonDist: number, breakDist: number, breakRiders: typeof peloton) => {
    const breakIds = new Set(breakRiders.map((r) => r.id));
    for (const r of peloton) {
      r.distance = breakIds.has(r.id) ? breakDist : pelotonDist;
      r.speed = 11.5;
      r.wPrimeBal = r.wPrimeMax;
    }
    return partitionPelotonGroups(peloton, []);
  };

  // Early stage (5km into 50km -> 90% left): low-threat solo domestique has terrain-aware early leash (~55-92s)
  let groups = setPackAt(5000, 5400, [lowRatedDom]); // ~35s gap
  const earlyCalm = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  assert.ok(
    earlyCalm.dynamicLeashSeconds >= 55 && earlyCalm.dynamicLeashSeconds <= 92,
    `Expected early low-threat leash ~55-92s, got ${earlyCalm.dynamicLeashSeconds}s`
  );
  assert.equal(earlyCalm.exceedsLeash, false);

  // Mid stage (27km into 50km -> 46% left): leash tightens into ~55-70s range
  groups = setPackAt(27000, 27900, [lowRatedDom]); // ~78s gap
  const midChase = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  assert.ok(
    midChase.dynamicLeashSeconds < earlyCalm.dynamicLeashSeconds,
    `Mid-stage leash (${midChase.dynamicLeashSeconds}s) should be tighter than early (${earlyCalm.dynamicLeashSeconds}s)`
  );
  assert.equal(midChase.exceedsLeash, true);

  // Late stage (42km into 50km -> 8km left): leash <= 18s
  groups = setPackAt(42000, 42350, [lowRatedDom]); // ~30s gap
  const lateUrgent = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  assert.ok(lateUrgent.dynamicLeashSeconds <= 18, `Expected <=18s leash inside 10km, got ${lateUrgent.dynamicLeashSeconds}s`);
  assert.equal(lateUrgent.severity, 'urgent');

  // Major GC leader in breakaway tightens early leash significantly
  groups = setPackAt(5000, 5850, [lowRatedDom, topLeader]); // ~74s gap
  const earlyGcThreat = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  assert.ok(
    earlyGcThreat.dynamicLeashSeconds < earlyCalm.dynamicLeashSeconds,
    'Major GC threat in breakaway should tighten leash'
  );
  assert.equal(earlyGcThreat.exceedsLeash, true);
});

test('Autonomous DS and rival AI teams chase dangerous breakaways when a weaker domestique is up front while L1 is in the peloton', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(50);
  const profile = analyzeStageProfile(route);

  const player = peloton.find((r) => r.isPlayer)!;
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const userBreakDom = peloton.find(
    (r) => r.isUserTeam && r.teamRole === 'domestique' && r.id !== player.id
  )!;
  // Make sure L1 is clearly stronger than the breakaway domestique
  userL1.rating = 90;
  userL1.gcRank = 2;
  userBreakDom.rating = 72;
  userBreakDom.stageJob = 'breakaway';
  player.stageJob = 'protect-leader';

  // Pick a rival team with an L1 leader and a weaker domestique to verify rival AI uses the exact same rule
  const rivalTeamName = peloton.find((r) => !r.isUserTeam && r.teamRole === 'leader' && Boolean(r.team))!.team!;
  const rivalL1 = peloton.find((r) => r.team === rivalTeamName && r.teamRole === 'leader')!;
  const rivalBreakDom = peloton.find((r) => r.team === rivalTeamName && r.teamRole === 'domestique')!;
  rivalL1.rating = 88;
  rivalL1.gcRank = 1;
  rivalBreakDom.rating = 71;

  const breakIds = new Set([userBreakDom.id, rivalBreakDom.id]);
  const placeBreakAtGapMeters = (pelotonDist: number, gapMeters: number) => {
    for (const r of peloton) {
      r.distance = breakIds.has(r.id) ? pelotonDist + gapMeters : pelotonDist;
      r.speed = 11.5;
      r.wPrimeBal = r.wPrimeMax;
      r.isBonked = false;
      r.targetRole = 'draft';
      r.pacelinePhase = 'following';
    }
    return partitionPelotonGroups(peloton, []);
  };

  // Scenario A: Small 30s breakaway at 20km into 50km -> inside leash -> DS stays Sit-In (hold fire for teammate)
  let groups = placeBreakAtGapMeters(20000, 345);
  let dsState = createInitialAutonomousDsState('sit-in');
  let step = stepAutonomousDomestiqueDsOrder({
    state: dsState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 300,
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(step.order, 'sit-in', 'Should hold fire while teammate breakaway is calmly inside dynamic leash');

  // Scenario B: Breakaway grows to ~105s (~1200m) at 25km into 50km -> exceeds leash -> DS switches squad to CHASE ('chase')!
  groups = placeBreakAtGapMeters(25000, 1210);
  step = stepAutonomousDomestiqueDsOrder({
    state: step.nextState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 360,
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(step.order, 'chase', 'DS must switch squad to CHASE when breakaway exceeds leash with weaker teammate up front');
  assert.equal(step.changed, true);
  assert.match(step.radioMessage || '', /CHASE/i);

  // Verify the player's live DS HUD now commands a watt-metered Chase pull!
  const hudOrder = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: step.order,
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.ok(hudOrder);
  assert.equal(hudOrder.showWattMeter, true);
  assert.ok(
    hudOrder.id === 'chase-coalition-pull' ||
      hudOrder.id === 'chase-coalition-queue' ||
      hudOrder.id === 'chase-panic-pull' ||
      hudOrder.id === 'chase-panic-queue',
    `Expected unified chase pull order, got ${hudOrder.id}`
  );
  assert.match(hudOrder.directiveTitle, /CHASE|CLOSE GAP/i);

  // Verify rival AI team with weaker domestique in break & L1 in peloton is ALSO authorized to chase
  const rivalPelotonMembers = peloton.filter(
    (r) => r.team === rivalTeamName && !breakIds.has(r.id)
  );
  const threat = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  const rivalHoldFire = shouldTeamHoldFireForTeammateInBreakaway({
    teamName: rivalTeamName,
    pelotonMembers: rivalPelotonMembers,
    groups,
    myGroupIdx: 1,
    allRiders: peloton,
    threat,
  });
  assert.equal(rivalHoldFire, false, 'Rival AI team should also authorize chasing when weaker domestique is up front past leash');
  // Under the multi-team Chase Coalition rules, teams with a rider in the leading breakaway
  // sit on instead of pulling, while teams without a rider up the road form the chase coalition.
  const controllingTeams = getControllingTeamsForGroup(groups[1], peloton, groups);
  assert.ok(
    !controllingTeams.includes(rivalTeamName),
    `Expected team ${rivalTeamName} with a rider in the leading breakaway to sit on, got [${controllingTeams.join(', ')}]`
  );
  assert.ok(
    controllingTeams.length >= 1,
    `Expected non-breakaway teams with protected leaders to form the chase coalition, got [${controllingTeams.join(', ')}]`
  );

  // Scenario C: Anti-flapping hysteresis holds CHASE even when gap shrinks to 72% of leash
  groups = placeBreakAtGapMeters(28000, Math.round(threat.dynamicLeashSeconds * 0.72 * 11.5));
  step = stepAutonomousDomestiqueDsOrder({
    state: step.nextState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 390,
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(step.order, 'chase', 'Hysteresis should keep CHASE active until breakaway is pulled safely below ~55% of leash');

  // Scenario D: When our L1 leader IS the one in the breakaway, DS holds fire and switches back to SIT IN
  breakIds.clear();
  breakIds.add(userL1.id);
  breakIds.add(rivalBreakDom.id);
  groups = placeBreakAtGapMeters(30000, 1200);
  // Ensure player & userBreakDom are in peloton while userL1 is up front -> verify shouldTeamHoldFire returns true
  const userPelotonMembers = peloton.filter((r) => r.isUserTeam && r.id !== userL1.id);
  const l1Threat = evaluateBreakawayThreatForGroup(groups[0], groups[1], peloton, 50);
  assert.equal(
    shouldTeamHoldFireForTeammateInBreakaway({
      teamName: player.team || '',
      pelotonMembers: userPelotonMembers,
      groups,
      myGroupIdx: 1,
      allRiders: peloton,
      threat: l1Threat,
    }),
    true,
    'Must NEVER chase down our own primary L1 leader in the breakaway'
  );
});

test('Autonomous DS switches to Lead Out in the finale and respects neutralized / exhausted safeguards', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(40);
  const profile = analyzeStageProfile(route);
  const sprintBanners: CourseBanner[] = [
    {
      id: 'sprint-1',
      type: 'sprint',
      distanceKm: 20,
      name: 'Mid Sprint',
    },
  ];

  const player = peloton.find((r) => r.isPlayer)!;
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  userL1.teamTarget = 'sprint';
  userL1.stageJob = 'earn-sprint-points';
  player.stageJob = 'protect-leader';

  const setUnifiedAt = (distMeters: number) => {
    for (const r of peloton) {
      r.distance = distMeters;
      r.speed = 12.2;
      r.currentGradient = 0.005;
      r.wPrimeBal = r.wPrimeMax;
      r.isBonked = false;
    }
    return partitionPelotonGroups(peloton, []);
  };

  // 1. Neutralized start -> always Sit In
  let groups = setUnifiedAt(1000);
  let dsState = createInitialAutonomousDsState('control');
  let step = stepAutonomousDomestiqueDsOrder({
    state: dsState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 30,
    totalDistanceKm: 40,
    stageProfile: profile,
    routeBanners: sprintBanners,
    isNeutralized: true,
  });
  assert.equal(step.order, 'sit-in');

  // 2. Approaching intermediate sprint banner (1.5 km away) with sprint leader -> Control + Sprint Train formation
  groups = setUnifiedAt(18500);
  step = stepAutonomousDomestiqueDsOrder({
    state: step.nextState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 500,
    totalDistanceKm: 40,
    stageProfile: profile,
    routeBanners: sprintBanners,
  });
  assert.equal(step.order, 'control', 'DS should switch to unified Control while forming Sprint Train approaching intermediate sprint');
  assert.equal(step.wantTrainFormation, true, 'DS should signal Sprint Train formation approaching intermediate sprint');
  assert.equal(step.trainMode, 'sprint');
  assert.match(step.radioMessage || '', /SPRINT TRAIN/i);

  // 3. Final 3.0 km to finish -> Control + Sprint Train formation
  groups = setUnifiedAt(37000);
  dsState = createInitialAutonomousDsState('sit-in');
  step = stepAutonomousDomestiqueDsOrder({
    state: dsState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 900,
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.equal(step.order, 'control', 'DS should hold unified Control + Sprint Train inside final 3.8 km');
  assert.equal(step.wantTrainFormation, true);
  assert.equal(step.trainMode, 'sprint');

  // 4. Exhausted domestique workforce -> falls back to Sit In so squad recovers
  for (const r of peloton) {
    if (r.isUserTeam && r.teamRole === 'domestique') {
      r.wPrimeBal = r.wPrimeMax * 0.10;
    }
  }
  step = stepAutonomousDomestiqueDsOrder({
    state: step.nextState,
    player,
    allRiders: peloton,
    groups,
    elapsedSeconds: 920,
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.equal(step.order, 'sit-in', 'DS should ease back to Sit In when squad domestiques are depleted on W prime');
});

test('Queue and rotate-off DS orders emit draft/recover targetRole with showWattMeter: false', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(50);
  const profile = analyzeStageProfile(route);
  const player = peloton.find((r) => r.isPlayer)!;
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const otherMate = peloton.find((r) => r.isUserTeam && !r.isPlayer && r.id !== userL1.id)!;
  const rivalBreak = peloton.find((r) => !r.isUserTeam && r.teamRole === 'domestique')!;

  // Ensure unified pack + player not active puller
  for (const r of peloton) {
    r.distance = 10000;
    r.speed = 11.5;
    r.wPrimeBal = r.wPrimeMax;
    r.currentGradient = 0.005;
    r.pacelinePhase = 'following';
    r.chaseStatus = 'IDLE';
  }
  const mkPaceline = (pullerId: string) => ({
    queue: [pullerId, player.id],
    activePullerId: pullerId,
    phase: 'pulling' as const,
    phaseTimer: 10,
    pullDuration: 30,
    dropDuration: 8,
  });
  let groups = partitionPelotonGroups(peloton, []);
  groups[0].pacelineState = mkPaceline(otherMate.id);

  // 1. control-queue
  let order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'control',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'control-queue');
  assert.equal(order?.targetRole, 'draft');
  assert.equal(order?.showWattMeter, false);

  // 2. control-rotating-off
  player.pacelinePhase = 'rotating-off';
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'control',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'control-rotating-off');
  assert.equal(order?.targetRole, 'recover');
  assert.equal(order?.showWattMeter, false);
  assert.equal(order?.targetWatts, Math.round(player.criticalPower * 0.62));

  // 3. Place breakaway at ~20s ahead for chase-panic-queue & chase-rotating-off
  rivalBreak.distance = 10240;
  groups = partitionPelotonGroups(peloton, []);
  const pelotonGroup = groups.find((g) => g.riderIds.includes(player.id))!;
  pelotonGroup.pacelineState = mkPaceline(otherMate.id);

  player.pacelinePhase = 'following';
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'chase',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'chase-panic-queue');
  assert.equal(order?.targetRole, 'draft');
  assert.equal(order?.showWattMeter, false);

  player.pacelinePhase = 'rotating-off';
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'chase',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'chase-rotating-off');
  assert.equal(order?.targetRole, 'recover');
  assert.equal(order?.showWattMeter, false);
  assert.equal(order?.targetWatts, Math.round(player.criticalPower * 0.62));

  // 4. Move breakaway far ahead (~104s) for chase-coalition-queue
  for (const r of peloton) {
    if (r.id === rivalBreak.id) {
      r.distance = 25200;
    } else {
      r.distance = 24000;
    }
  }
  rivalBreak.gcRank = 1;
  groups = partitionPelotonGroups(peloton, []);
  const midGroup = groups.find((g) => g.riderIds.includes(player.id))!;
  midGroup.pacelineState = mkPaceline(otherMate.id);
  player.pacelinePhase = 'following';
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'chase',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'chase-coalition-queue');
  assert.equal(order?.targetRole, 'draft');
  assert.equal(order?.showWattMeter, false);
});

test('Breakaway job auto-pivots when dropped or break is out of reach, prioritizes dropped L2/L3, and keeps W\' copy accurate', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(50);
  const profile = analyzeStageProfile(route);

  const player = peloton.find((r) => r.isPlayer)!;
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const userL2 =
    peloton.find((r) => r.isUserTeam && r.teamRole === 'secondary-leader') ||
    (() => {
      const mate = peloton.find((r) => r.isUserTeam && r.id !== player.id && r.id !== userL1.id)!;
      mate.teamRole = 'secondary-leader';
      return mate;
    })();
  player.stageJob = 'breakaway';
  player.isTrainerControlled = true;

  // 1. In Group 1 with W' at 42% -> breakaway-prep with live "42%" copy (never claims <55% when higher)
  for (const r of peloton) {
    r.distance = 8000;
  }
  player.wPrimeBal = player.wPrimeMax * 0.42;
  let groups = partitionPelotonGroups(peloton, []);
  let order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'breakaway-prep');
  assert.match(order?.message || '', /42%/);

  // 2. Dropped far behind the peloton (large front group) with HIGH W' (82%) and L2 also dropped in same group -> pivot to escort L2
  const trailingCompanions = peloton.filter((r) => !r.isUserTeam).slice(0, 4);
  for (const r of peloton) {
    r.distance = 12000;
  }
  player.distance = 11200;
  player.wPrimeBal = player.wPrimeMax * 0.82;
  userL2.distance = 11198;
  for (const comp of trailingCompanions) {
    comp.distance = 11200;
  }
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'pivot-escort-leader');
  assert.equal(order?.isPivot, true);
  assert.equal(order?.targetLeaderId, userL2.id);
  assert.match(order?.directiveTitle || '', /L2/);

  // 3. Dropped far behind the peloton with high W' (82%) and NO dropped leaders (L1 & L2 safe in G1) -> own-result-draft
  userL1.distance = 12000;
  userL2.distance = 12000;
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'own-result-draft');
  assert.equal(order?.isPivot, true);
  assert.doesNotMatch(order?.message || '', /55%/);

  // 4. Dropped behind a swollen (> 6 riders) breakaway -> pivots cleanly instead of stuck W' prep
  const swollenBreak = peloton.filter((r) => !r.isUserTeam).slice(0, 8);
  for (const r of peloton) {
    r.distance = 12000;
  }
  for (const r of swollenBreak) {
    r.distance = 12250;
  }
  userL1.distance = 12250;
  userL2.distance = 12250;
  player.distance = 12000;
  player.wPrimeBal = player.wPrimeMax * 0.90;
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.ok(order?.id.startsWith('own-result-'), `Expected own-result pivot behind >6-rider break, got ${order?.id}`);
  assert.notEqual(order?.id, 'breakaway-prep');

  // 5. Bridge hysteresis: at 350m behind a small breakaway, recovering from pivot stays pivoted; at 300m re-enters bridge
  const smallBreak = peloton.filter((r) => !r.isUserTeam).slice(0, 3);
  for (const r of peloton) {
    r.distance = 12000;
  }
  for (const r of smallBreak) {
    r.distance = 12350;
  }
  player.distance = 12000;
  player.wPrimeBal = player.wPrimeMax * 0.85;
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
    previousOrderId: 'own-result-draft',
  });
  assert.equal(order?.isPivot, true, `Hysteresis should keep pivot at 350m when recovering from pivot, got ${order?.id}`);
  assert.notEqual(order?.id, 'breakaway-bridge');

  for (const r of smallBreak) {
    r.distance = 12300;
  }
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
    previousOrderId: 'own-result-draft',
  });
  assert.equal(order?.id, 'breakaway-bridge');

  // 6. Inside final 3km in Group 1 with >6 riders -> own-result finale instead of breakaway-prep
  for (const r of peloton) {
    r.distance = 48500;
  }
  player.distance = 48500;
  player.wPrimeBal = player.wPrimeMax * 0.90;
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.ok(order?.id.startsWith('own-result-'), `Expected own-result inside final 3km, got ${order?.id}`);
  assert.notEqual(order?.id, 'breakaway-prep');
});

test('Go-For-Win job uses win-finale-prep in G1 with low W\' and pivots when dropped out of finale', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(50);
  const profile = analyzeStageProfile(route);

  const player = peloton.find((r) => r.isPlayer)!;
  const userL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  const userL2 =
    peloton.find((r) => r.isUserTeam && r.teamRole === 'secondary-leader') ||
    (() => {
      const mate = peloton.find((r) => r.isUserTeam && r.id !== player.id && r.id !== userL1.id)!;
      mate.teamRole = 'secondary-leader';
      return mate;
    })();
  player.stageJob = 'go-for-win';
  player.isTrainerControlled = true;

  // 1. In G1 in finale (44km / 50km) with W' at 38% -> win-finale-prep showing live 38% copy
  for (const r of peloton) {
    r.distance = 44000;
  }
  player.wPrimeBal = player.wPrimeMax * 0.38;
  let groups = partitionPelotonGroups(peloton, []);
  let order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'win-finale-prep');
  assert.match(order?.message || '', /38%/);

  // 2. Dropped >350m behind G1 in finale with no dropped leader -> own-result pivot
  const tail = peloton.filter((r) => !r.isUserTeam).slice(0, 4);
  for (const r of peloton) {
    r.distance = 44000;
  }
  player.distance = 43400;
  player.wPrimeBal = player.wPrimeMax * 0.75;
  for (const r of tail) {
    r.distance = 43400;
  }
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'own-result-draft');
  assert.equal(order?.isPivot, true);

  // 3. Dropped >350m behind G1 in finale with L2 also dropped in same group -> pivot-escort-leader targeting L2
  userL2.distance = 43400;
  userL1.distance = 44000;
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'pivot-escort-leader');
  assert.equal(order?.targetLeaderId, userL2.id);

  // 4. Dropped far back inside final 1km -> own-result-sprint instead of win-finale-sprint
  userL2.distance = 49600;
  userL1.distance = 49600;
  for (const r of peloton) {
    r.distance = 49600;
  }
  player.distance = 49200;
  for (const r of tail) {
    r.distance = 49200;
  }
  groups = partitionPelotonGroups(peloton, []);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 50,
    stageProfile: profile,
  });
  assert.equal(order?.id, 'own-result-sprint');
  assert.equal(order?.isPivot, true);
});



