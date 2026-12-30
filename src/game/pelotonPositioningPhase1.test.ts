import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute, RiderState } from './types.ts';
import {
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
  isRiderActiveDutyDomestique,
  updatePlayerTeammateTether,
  BIKE_LENGTH,
} from './drafting.ts';
import { calculateDraftFollowWattage, stepPhysics } from './physics.ts';
import { updateWPrimeBalance } from './physiology.ts';
import {
  applyPlayerLaneSideDirectionStep,
  setPlayerLaneSideExplicit,
} from './playerLaneSide.ts';
import { PELOTON_POSITIONING_CONFIG } from './pelotonPositioningConfig.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

const FLAT_ROUTE: CourseRoute = {
  id: 'phase1-flat-test',
  name: 'Phase 1 Flat Test',
  description: 'Straight flat road for peloton positioning verification',
  totalDistanceKm: 20,
  totalAscentMeters: 0,
  maxGradient: 0,
  sectors: [
    {
      id: 's1',
      name: 'Flat Straight',
      startKm: 0,
      endKm: 20,
      description: 'Straight flat road',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    },
  ],
};

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: 'all-rounder',
    team: overrides.team ?? 'Team Alpha',
    isUserTeam: overrides.isUserTeam ?? false,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#f1c27d',
    weightKg: 70,
    bikeWeightKg: 7.2,
    criticalPower: 350,
    wPrimeMax: 20000,
    cdaBase: 0.28,
    maxSprintPower: 1200,
    distance: 1000,
    speed: 12.0,
    power: 280,
    cadence: 90,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    heartRate: 150,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 280,
    draftBenefit: 0.42,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: 0,
    lane3dM: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('Phase 1.1: Boxed-in player gets blocked fatigue parity (matches AI W\' preservation) and braking 0W physio parity', () => {
  const dt = 1 / 30;
  const blocker = makeRider({
    id: 'front-blocker',
    team: 'Rival A',
    distance: 1002.45,
    speed: 11.5,
    power: 260,
    targetPower: 260,
    lane3dM: 0.0,
  });
  const leftWall = makeRider({
    id: 'left-wall',
    team: 'Rival B',
    distance: 1000.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: -0.95,
  });
  const rightWall = makeRider({
    id: 'right-wall',
    team: 'Rival C',
    distance: 1000.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.95,
  });
  const player = makeRider({
    id: 'player',
    name: 'Human Player',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    isUserTeam: true,
    distance: 1000.0,
    speed: 11.5,
    power: 620,
    targetPower: 620,
    realTrainerWatts: 340,
    lane3dM: 0.42, // in shoulder seam (0.36..0.66m) where previously player burned full 620W!
    draftBenefit: 0.40,
    wPrimeBal: 20000,
  });
  const aiTwin = makeRider({
    id: 'ai-twin',
    team: 'Rival D',
    distance: 1000.0,
    speed: 11.5,
    power: 620,
    targetPower: 620,
    lane3dM: 0.0,
    draftBenefit: 0.40,
    wPrimeBal: 20000,
  });

  // Boxed-in on both sides: player must be governed to blocked speed with zero W' burn
  for (let i = 0; i < 45; i++) {
    player.desiredPowerWatts = 620;
    player.power = 620;
    aiTwin.desiredPowerWatts = 620;
    aiTwin.power = 620;
    applyBlockedPowerGovernor([blocker, leftWall, rightWall, player, aiTwin], { dtSeconds: dt });

    player.wPrimeBal = updateWPrimeBalance({
      currentWPrime: player.wPrimeBal,
      wPrimeMax: player.wPrimeMax,
      criticalPower: player.criticalPower,
      powerWatts: player.physioPowerWatts ?? player.power,
      dtSeconds: dt,
      glycogenPercent: player.glycogenPercent,
    }).newWPrime;
    aiTwin.wPrimeBal = updateWPrimeBalance({
      currentWPrime: aiTwin.wPrimeBal,
      wPrimeMax: aiTwin.wPrimeMax,
      criticalPower: aiTwin.criticalPower,
      powerWatts: aiTwin.physioPowerWatts ?? aiTwin.power,
      dtSeconds: dt,
      glycogenPercent: aiTwin.glycogenPercent,
    }).newWPrime;
  }

  assert.equal(player.isBoxedIn, true, 'boxed-in player flags isBoxedIn for HUD cue');
  assert.equal(player.isBlockedPowerGoverned, true, 'boxed-in player is governed even in shoulder seam');
  assert.equal(player.desiredPowerWatts, 620, 'desiredPowerWatts preserves pre-governed input');
  assert.ok(
    (player.physioPowerWatts ?? 999) < player.criticalPower,
    `physioPowerWatts (${Math.round(player.physioPowerWatts ?? 0)}W) clamped below CP`
  );
  assert.equal(player.wPrimeBal, 20000, 'zero W\' wasted while boxed in');
  assert.equal(player.wPrimeBal, aiTwin.wPrimeBal, 'player W\' parity matches governed AI');

  // Hard corner braking parity: human physioPowerWatts drops to 0W while realTrainerWatts stays untouched
  player.isBraking = true;
  player.brakeIntensity = 0.45;
  player.desiredPowerWatts = 620;
  player.power = 620;
  applyBlockedPowerGovernor([player], { dtSeconds: dt });
  assert.equal(player.physioPowerWatts, 0, 'hard-braking player burns 0W physiologically (AI parity)');
  assert.equal(player.realTrainerWatts, 340, 'raw realTrainerWatts preserved untouched for FIT export');
});

test('Phase 1.2: wasSpeedCappedByLock caps ONLY physioPowerWatts and never caps rider.power in stepPhysics (preserves breakout)', () => {
  const dt = 1 / 30;
  const leader = makeRider({
    id: 'lead',
    team: 'Rival',
    distance: 1002.10, // wheelGap = 0.35m <= BLOCK_GAP (0.72m)
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
    lastAccelMps2: 0,
  });
  const follower = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'User',
    distance: 1000.0,
    speed: 11.9, // slightly faster -> triggers speed cap in apply3DSoftWheelLockAndBlocking
    power: 390,
    targetPower: 390,
    lane3dM: 0.44, // inside 0.50m wheel-lock lateral band, outside 0.36m direct cone
    lastAccelMps2: 0.05,
  });

  apply3DSoftWheelLockAndBlocking([leader, follower], dt);
  assert.equal(follower.isWheelLocked3D, true);
  assert.equal(follower.wasSpeedCappedByLock, true, 'post-physics lock records speed-cap parity flag');

  // Next tick: player pushes 560W in seam — physioPowerWatts is parity-capped, but rider.power stays high for stepPhysics breakout!
  follower.desiredPowerWatts = 560;
  follower.targetPower = 560;
  follower.power = 560;
  applyBlockedPowerGovernor([leader, follower], { dtSeconds: dt });

  assert.equal(follower.power, 560, 'rider.power is NOT clamped by wasSpeedCappedByLock');
  assert.ok(
    (follower.physioPowerWatts ?? 999) < follower.power - 80,
    `physioPowerWatts (${Math.round(follower.physioPowerWatts ?? 0)}W) capped below unthrottled power (${follower.power}W)`
  );

  const phys = stepPhysics({
    speedMps: follower.speed,
    powerWatts: Math.max(0, follower.power - (follower.trafficPushTaxWatts ?? 0)),
    totalMassKg: follower.weightKg + follower.bikeWeightKg,
    gradient: 0,
    cdaBase: follower.cdaBase,
    draftReduction: follower.draftBenefit,
    posture: follower.posture,
    dtSeconds: dt,
  });
  assert.ok(
    phys.acceleration >= 0.18,
    `stepPhysics still achieves breakout acceleration (${phys.acceleration.toFixed(3)} m/s^2)`
  );
});

test('Phase 1.3: Surge-to-Slip obeys 0.40s sustain gate, trainer vs manual threshold, and never fires on tetheredTeammateId', () => {
  const dt = 0.05;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  const rivalBlocker = makeRider({
    id: 'rival-blk',
    team: 'Rival',
    distance: 1002.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    distance: 1000.0,
    speed: 11.5,
    power: 460,
    targetPower: 460,
    lane3dM: 0.05,
    draftBenefit: 0.40,
  });

  // Brief 0.15s trainer blip (< 0.25s sustain gate) must NOT engage Surge-to-Slip
  for (let i = 0; i < 3; i++) {
    player.desiredPowerWatts = 460;
    player.power = 460;
    applyBlockedPowerGovernor([rivalBlocker, player], { dtSeconds: dt });
  }
  assert.equal(player.surgeSlipSide ?? 0, 0, 'brief 0.15s trainer blip does not trigger Surge-to-Slip');

  // Sustained >= 0.25s triggers Surge-to-Slip for trainer rider and PackPositioning3D steers player laterally into clean air
  for (let i = 0; i < 6; i++) {
    player.desiredPowerWatts = 460;
    player.power = 460;
    applyBlockedPowerGovernor([rivalBlocker, player], { dtSeconds: dt });
  }
  assert.notEqual(player.surgeSlipSide ?? 0, 0, 'sustained surplus triggers Surge-to-Slip side');
  assert.ok((player.surgeSlipTimerSec ?? 0) > 0.5, 'Surge-to-Slip hysteresis timer armed');

  for (let f = 0; f < 30; f++) {
    positioning.update([rivalBlocker, player], spline, 1 / 30, 20000, false);
  }
  assert.ok(
    Math.abs((player.lane3dM ?? 0) - (rivalBlocker.lane3dM ?? 0)) > 0.55,
    `PackPositioning3D moves player out into clean air (latDiff=${Math.abs((player.lane3dM ?? 0) - (rivalBlocker.lane3dM ?? 0)).toFixed(2)}m)`
  );

  // Tethered teammate as direct blocker: Surge-to-Slip MUST NOT fire!
  const teammate = makeRider({
    id: 'mate-1',
    name: 'Leadout Mate',
    team: 'User Squad',
    isUserTeam: true,
    distance: 1002.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
  });
  const playerTethered = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: false,
    team: 'User Squad',
    isUserTeam: true,
    distance: 1000.0,
    speed: 11.5,
    power: 520,
    targetPower: 520,
    lane3dM: 0.05,
    draftBenefit: 0.40,
  });
  for (let i = 0; i < 20; i++) {
    playerTethered.desiredPowerWatts = 520;
    playerTethered.power = 520;
    applyBlockedPowerGovernor([teammate, playerTethered], { dtSeconds: dt });
  }
  assert.equal(playerTethered.tetheredTeammateId, 'mate-1', 'tether acquired behind teammate');
  assert.equal(
    playerTethered.surgeSlipSide ?? 0,
    0,
    'Surge-to-Slip does NOT trigger when blocker is tetheredTeammateId'
  );
});

test('Phase 1.4: Active-duty domestique clears 3-wide passive wall without ping-ponging and two domestiques avoid jamming', () => {
  const dt = 1 / 30;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  const wallLeft = makeRider({ id: 'w-l', team: 'Rival 1', distance: 1002.3, speed: 11.2, power: 230, targetPower: 230, lane3dM: -0.95 });
  const wallMid = makeRider({ id: 'w-m', team: 'Rival 2', distance: 1002.3, speed: 11.2, power: 230, targetPower: 230, lane3dM: 0.0 });
  const wallRight = makeRider({ id: 'w-r', team: 'Rival 3', distance: 1002.3, speed: 11.2, power: 230, targetPower: 230, lane3dM: 0.95 });
  const dom = makeRider({
    id: 'dom-1',
    name: 'Working Domestique',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    pacelinePhase: 'following', // previously failed isPulling!
    targetRole: 'pull',
    distance: 1000.0,
    speed: 11.2,
    power: 460,
    targetPower: 460,
    lane3dM: 0.0,
  });

  const all = [wallLeft, wallMid, wallRight, dom];
  assert.equal(isRiderActiveDutyDomestique(dom, 'work', all), true, 'working domestique classified active-duty');

  let firstSide: -1 | 0 | 1 = 0;
  let sideFlipped = false;

  for (let tick = 0; tick < 240; tick++) {
    for (const r of all) {
      r.desiredPowerWatts = r.targetPower;
      r.power = r.targetPower;
    }
    applyBlockedPowerGovernor(all, { dtSeconds: dt, teamOrder: 'work' });
    if (dom.activeDutyFilterActive && (dom.activeDutyFilterSide ?? 0) !== 0) {
      if (firstSide === 0) firstSide = dom.activeDutyFilterSide!;
      else if (dom.activeDutyFilterSide !== firstSide) sideFlipped = true;
    }

    for (const r of all) {
      const step = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts ?? 0)),
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = step.acceleration;
      r.speed = step.nextSpeedMps;
      r.distance += step.distanceTraveledMeters;
    }
    apply3DSoftWheelLockAndBlocking(all, dt);
    positioning.update(all, spline, dt, 20000, false);
  }

  assert.notEqual(firstSide, 0, 'active-duty domestique engaged outside-filtering override after urgency threshold');
  assert.equal(sideFlipped, false, 'anti-ping-pong hysteresis prevents left/right flipping');
  assert.ok(
    dom.distance > wallMid.distance + 1.5,
    `active-duty domestique passed 3-wide wall cleanly (dom=${dom.distance.toFixed(1)}m vs wall=${wallMid.distance.toFixed(1)}m)`
  );

  // Multi-domestique anti-jam check: second active-duty domestique chooses opposite rail or stagger
  const b1 = makeRider({ id: 'b1', team: 'R', distance: 2002.2, speed: 11.0, power: 220, targetPower: 220, lane3dM: 0.0 });
  const domA = makeRider({
    id: 'dom-a',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'pull',
    distance: 2000.0,
    speed: 11.0,
    power: 440,
    targetPower: 440,
    lane3dM: 2.6,
    activeDutyFilterActive: true,
    activeDutyFilterSide: 1,
    activeDutyFilterCommitSec: 2.0,
  });
  const domB = makeRider({
    id: 'dom-b',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'pull',
    distance: 1999.8,
    speed: 11.0,
    power: 440,
    targetPower: 440,
    lane3dM: 0.05,
    blockedDurationSec: PELOTON_POSITIONING_CONFIG.activeDuty.blockedUrgencySec,
  });
  applyBlockedPowerGovernor([b1, domA, domB], { dtSeconds: dt, teamOrder: 'work' });
  assert.equal(domB.activeDutyFilterActive, true);
  assert.ok(
    domB.activeDutyFilterSide === -1 || (domB.activeDutyFilterStaggerIdx ?? 0) > 0,
    `second domestique avoids occupied right rail (side=${domB.activeDutyFilterSide}, stagger=${domB.activeDutyFilterStaggerIdx})`
  );
});

test('Phase 1.5: Sticky Teammate Wheel-Tether mirrors lane, blocks AI cut-ins, drops on rotate-off/bonk, and obeys 0.75s manual cooldown', () => {
  const dt = 1 / 30;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  const mate = makeRider({
    id: 'mate-lead',
    name: 'Super Domestique',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'pull',
    distance: 1002.8,
    speed: 12.2,
    power: 400,
    targetPower: 400,
    lane3dM: 0.0,
    activeDutyFilterActive: true,
    activeDutyFilterSide: 1,
    activeDutyFilterCommitSec: 2.2,
  });
  const player = makeRider({
    id: 'player',
    name: 'Leader Player',
    isPlayer: true,
    team: 'User Squad',
    isUserTeam: true,
    distance: 1000.0,
    speed: 12.2,
    power: 290,
    targetPower: 290,
    lane3dM: 0.1,
  });
  const rivalCutter = makeRider({
    id: 'rival-cut',
    team: 'Rival Squad',
    distance: 1000.8,
    speed: 12.2,
    power: 290,
    targetPower: 290,
    lane3dM: -0.95,
  });

  // Acquire tether & verify player mirrors teammate swinging out to right passing rail while rival does not cut in
  for (let i = 0; i < 45; i++) {
    updatePlayerTeammateTether([mate, player, rivalCutter], dt);
    positioning.update([mate, player, rivalCutter], spline, dt, 20000, false);
  }
  assert.equal(player.tetheredTeammateId, 'mate-lead', 'player stays tethered while mirroring teammate');
  assert.ok(
    (player.lane3dM ?? 0) > 0.9,
    `player mirrored teammate swing toward right lane (playerLane=${(player.lane3dM ?? 0).toFixed(2)}m, mateLane=${(mate.lane3dM ?? 0).toFixed(2)}m)`
  );
  assert.ok(
    Math.abs((rivalCutter.lane3dM ?? 0) - (mate.lane3dM ?? 0)) > 0.75,
    `rival avoided cutting into player-teammate corridor (rivalLane=${(rivalCutter.lane3dM ?? 0).toFixed(2)}m)`
  );

  // Manual Left/Right immediately releases tether cleanly
  applyPlayerLaneSideDirectionStep(player, 'left');
  assert.equal(player.tetheredTeammateId, null, 'tapping Left immediately releases tether');
  assert.equal(player.tetherCooldownTeammateId, 'mate-lead');

  // Even after returning to Center, 0.75s cooldown prevents instant snap-back onto same teammate
  player.lane3dM = mate.lane3dM;
  setPlayerLaneSideExplicit(player, null);
  updatePlayerTeammateTether([mate, player], 0.30);
  assert.equal(player.tetheredTeammateId, null, 'still within 0.75s cooldown on same teammate');

  // After remaining cooldown expires (> 0.75s total), auto-reacquires cleanly
  updatePlayerTeammateTether([mate, player], 0.25);
  updatePlayerTeammateTether([mate, player], 0.25);
  assert.equal(player.tetheredTeammateId, 'mate-lead', 'auto-reacquires after 0.75s Center cooldown');

  // Immediately drops when teammate transitions to rotating-off
  mate.pacelinePhase = 'rotating-off';
  mate.pacelineRotationState = 'SWINGING_OFF';
  updatePlayerTeammateTether([mate, player], dt);
  assert.equal(player.tetheredTeammateId, null, 'drops immediately when teammate starts rotating off');

  // Re-acquire then immediately drop when teammate bonks
  mate.pacelinePhase = 'pulling';
  mate.pacelineRotationState = 'WORKING_LINE';
  updatePlayerTeammateTether([mate, player], dt);
  assert.equal(player.tetheredTeammateId, 'mate-lead');
  mate.isBonked = true;
  updatePlayerTeammateTether([mate, player], dt);
  assert.equal(player.tetheredTeammateId, null, 'drops immediately when teammate bonks');
});

test('Phase 1.6: Boxed-in player putting out big watts parts passive wall, arms Surge-to-Slip, and unclamps power to move up', () => {
  const dt = 1 / 30;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  // 3-wide passive peloton wall boxing the human player in on both sides
  const blocker = makeRider({
    id: 'wall-mid',
    team: 'Rival 1',
    distance: 1002.15,
    speed: 11.4,
    power: 230,
    targetPower: 230,
    lane3dM: 0.0,
  });
  const leftWall = makeRider({
    id: 'wall-left',
    team: 'Rival 2',
    distance: 1000.2,
    speed: 11.4,
    power: 230,
    targetPower: 230,
    lane3dM: -0.78,
  });
  const rightWall = makeRider({
    id: 'wall-right',
    team: 'Rival 3',
    distance: 1000.2,
    speed: 11.4,
    power: 230,
    targetPower: 230,
    lane3dM: 0.78,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    isUserTeam: true,
    distance: 1000.0,
    speed: 11.4,
    power: 560,
    targetPower: 560,
    lane3dM: 0.0,
    draftBenefit: 0.42,
  });

  const riders = [blocker, leftWall, rightWall, player];
  let sawBoxedIn = false;
  let sawUnclampedMoveUp = false;

  for (let i = 0; i < 90; i++) {
    player.desiredPowerWatts = 560;
    player.power = 560;
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    if (player.isBoxedIn) sawBoxedIn = true;
    if (!player.isBoxedIn && !player.isBlockedPowerGoverned && player.power >= 500) {
      sawUnclampedMoveUp = true;
    }
    positioning.update(riders, spline, dt, 20000, false);
  }

  assert.equal(sawBoxedIn, true, 'starts genuinely boxed in behind the 3-wide wall');
  assert.equal(
    sawUnclampedMoveUp,
    true,
    `boxed-in player pushing big watts breaks out and unclamps power (finalLane=${(player.lane3dM ?? 0).toFixed(2)}m, blockerLane=${(blocker.lane3dM ?? 0).toFixed(2)}m, isBoxedIn=${player.isBoxedIn})`
  );
  assert.ok(
    Math.abs((player.lane3dM ?? 0) - (blocker.lane3dM ?? 0)) > 0.55,
    `player shifts cleanly out of blocker lane (latDiff=${Math.abs((player.lane3dM ?? 0) - (blocker.lane3dM ?? 0)).toFixed(2)}m)`
  );
});

test('Calm Overhaul 1: Cruising Surge-to-Slip is debounced for AI & manual human, requires 65W behind locked/draft wheel, and attackers stay instant', () => {
  const dt = 0.05;
  const frontWheel = makeRider({
    id: 'front-wheel',
    team: 'Rival',
    distance: 1002.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
  });

  // 1. Cruising AI behind its own draftLeaderId: brief 0.25s ripple must NOT fire Surge-to-Slip
  const cruisingAi = makeRider({
    id: 'cruising-ai',
    team: 'Rival B',
    targetRole: 'draft',
    distance: 1000.0,
    speed: 11.5,
    power: 350,
    targetPower: 350,
    lane3dM: 0.0,
    draftBenefit: 0.40,
    draftLeaderId: 'front-wheel',
    wheelLockLeaderId: 'front-wheel',
  });
  for (let i = 0; i < 5; i++) {
    cruisingAi.desiredPowerWatts = 350;
    cruisingAi.power = 350;
    applyBlockedPowerGovernor([frontWheel, cruisingAi], { dtSeconds: dt });
  }
  assert.equal(cruisingAi.surgeSlipSide ?? 0, 0, 'brief 0.25s AI ripple does not trigger Surge-to-Slip');

  // 2. Cruising AI with < 65W surplus behind its own locked wheel stays tucked even when sustained
  // Match wattage at 11.5 m/s in 40% draft is ~175-205W, so use +45W above required match watts.
  const probeRider = makeRider({
    id: 'probe',
    team: 'Rival B',
    targetRole: 'draft',
    distance: 1000.0,
    speed: 11.5,
    power: 200,
    targetPower: 200,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  probeRider.desiredPowerWatts = 200;
  applyBlockedPowerGovernor([frontWheel, probeRider], { dtSeconds: dt });
  const matchW = probeRider.power;
  const sub65W = matchW + 45;
  cruisingAi.surgeSlipSurplusSec = 0;
  cruisingAi.surgeSlipSide = 0;
  cruisingAi.surgeSlipTimerSec = 0;
  for (let i = 0; i < 20; i++) {
    cruisingAi.desiredPowerWatts = sub65W;
    cruisingAi.power = sub65W;
    applyBlockedPowerGovernor([frontWheel, cruisingAi], { dtSeconds: dt });
  }
  assert.equal(cruisingAi.surgeSlipSide ?? 0, 0, 'sub-65W surplus behind own wheelLockLeaderId stays locked');
  assert.equal(cruisingAi.isBlockedPowerGoverned, true, 'sub-65W cruising ripple matches wheel without push tax');

  // 3. Cruising AI with < 90W surplus (e.g. +80W) stays locked even with no wheelLockLeaderId
  const cruisingNoLock = makeRider({
    id: 'cruising-no-lock',
    team: 'Rival B',
    targetRole: 'draft',
    distance: 1000.0,
    speed: 11.5,
    power: matchW + 80,
    targetPower: matchW + 80,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  for (let i = 0; i < 20; i++) {
    cruisingNoLock.desiredPowerWatts = matchW + 80;
    cruisingNoLock.power = matchW + 80;
    applyBlockedPowerGovernor([frontWheel, cruisingNoLock], { dtSeconds: dt });
  }
  assert.equal(
    cruisingNoLock.surgeSlipSide ?? 0,
    0,
    'sub-90W cruising surplus stays suppressed even without wheelLockLeaderId'
  );

  // 4. Cruising AI with >= 90W surplus stays debounced at 0.60s and breaks out after >= 0.75s
  const highSurplusW = matchW + 95;
  for (let i = 0; i < 12; i++) {
    cruisingAi.desiredPowerWatts = highSurplusW;
    cruisingAi.power = highSurplusW;
    applyBlockedPowerGovernor([frontWheel, cruisingAi], { dtSeconds: dt });
  }
  assert.equal(cruisingAi.surgeSlipSide ?? 0, 0, 'cruising >=90W surplus does not fire before 0.75s sustain gate');
  for (let i = 0; i < 4; i++) {
    cruisingAi.desiredPowerWatts = highSurplusW;
    cruisingAi.power = highSurplusW;
    applyBlockedPowerGovernor([frontWheel, cruisingAi], { dtSeconds: dt });
  }
  assert.notEqual(cruisingAi.surgeSlipSide ?? 0, 0, 'sustained >=90W surplus breaks out after 0.75s sustain gate');

  // 4. Manual/Sim human cruising rider is also debounced for 0.25s
  const cruisingManualHuman = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: false,
    team: 'User Squad',
    targetRole: 'draft',
    distance: 1000.0,
    speed: 11.5,
    power: highSurplusW,
    targetPower: highSurplusW,
    lane3dM: 0.0,
    draftBenefit: 0.40,
    wheelLockLeaderId: 'front-wheel',
  });
  for (let i = 0; i < 5; i++) {
    cruisingManualHuman.desiredPowerWatts = highSurplusW;
    cruisingManualHuman.power = highSurplusW;
    applyBlockedPowerGovernor([frontWheel, cruisingManualHuman], { dtSeconds: dt });
  }
  assert.equal(cruisingManualHuman.surgeSlipSide ?? 0, 0, 'manual/sim cruising human 0.25s ripple is debounced');

  // 5. Active attacker fires instant Pass-First Surge-to-Slip on tick 1
  const attacker = makeRider({
    id: 'attacker',
    team: 'Rival C',
    targetRole: 'attack',
    distance: 1000.0,
    speed: 11.5,
    power: highSurplusW,
    targetPower: highSurplusW,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  attacker.desiredPowerWatts = highSurplusW;
  applyBlockedPowerGovernor([frontWheel, attacker], { dtSeconds: dt });
  assert.notEqual(attacker.surgeSlipSide ?? 0, 0, 'attacking rider still gets instant Pass-First Surge-to-Slip');
});

test('Calm Overhaul 2: Human teammate tether holds deadband (<=0.12m) calmly and wakes on >=0.35m lane change', () => {
  const dt = 1 / 30;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  const mate = makeRider({
    id: 'mate-calm',
    name: 'Mate',
    team: 'User Squad',
    isUserTeam: true,
    distance: 1002.6,
    speed: 12.0,
    power: 300,
    targetPower: 300,
    lane3dM: 0.0,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'User Squad',
    isUserTeam: true,
    distance: 1000.0,
    speed: 12.0,
    power: 240,
    targetPower: 240,
    lane3dM: 0.08, // within 0.12m deadband
  });

  // Prime tether & initial state
  updatePlayerTeammateTether([mate, player], dt);
  assert.equal(player.tetheredTeammateId, 'mate-calm');
  positioning.update([mate, player], spline, dt, 20000, false);
  const mateSt = positioning.getRiderSpatialState('mate-calm')! as unknown as {
    laneM: number;
    laneVelMps: number;
  };
  const playerSt = positioning.getRiderSpatialState('player')!;
  const preCalmLane = playerSt.laneM;

  // Small <=0.12m wobble on teammate keeps player holding lane with calm flag (isTetherLaneChangeActive=false)
  mateSt.laneM = preCalmLane + 0.08; // dLat = 0.08m <= 0.12m deadband
  mateSt.laneVelMps = 0.10; // below 0.25 m/s velocity-lead threshold
  positioning.update([mate, player], spline, dt, 20000, false);
  const stCalm = positioning.getRiderSpatialState('player')!;
  assert.equal(stCalm.isTetherLaneChangeActive, false, 'small <=0.12m offset stays calm');
  assert.ok(Math.abs(stCalm.targetLaneM - preCalmLane) < 1e-4, 'targetLaneM holds steady inside 0.12m deadband');

  // Real >=0.35m teammate lane change activates responsive mirroring
  mateSt.laneM = preCalmLane + 0.60; // dLat = 0.60m >= 0.35m
  positioning.update([mate, player], spline, dt, 20000, false);
  const stActive = positioning.getRiderSpatialState('player')!;
  assert.equal(stActive.isTetherLaneChangeActive, true, 'real >=0.35m lane change lifts calm tether caps');
  assert.ok(stActive.targetLaneM > preCalmLane + 0.3, 'player mirrors real teammate lane change');
});

test('Calm Overhaul 3: Human domestique seeking protected leader from behind suppresses tether onto non-leader teammates', () => {
  const dt = 1 / 30;
  const protectedLeader = makeRider({
    id: 'team-l1',
    name: 'Protected Leader',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'leader',
    targetRole: 'draft',
    distance: 1008.0, // 8.0m ahead -> signedLongToLeader = -8.0m in [-25, 0.4)
    speed: 12.0,
    lane3dM: 0.5,
  });
  const randomTeammate = makeRider({
    id: 'other-mate',
    name: 'Other Mate',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'draft',
    distance: 1002.6, // right inside normal tether acquire pocket
    speed: 12.0,
    lane3dM: 0.0,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    careerProtectedLeaderId: 'team-l1',
    activeDomestiqueDsOrderId: 'protect-escort',
    careerFreeRoleUnlocked: false,
    distance: 1000.0,
    speed: 12.0,
    lane3dM: 0.0,
    tetheredTeammateId: 'other-mate', // pre-existing tether should be cleared
  });

  updatePlayerTeammateTether([protectedLeader, randomTeammate, player], dt);
  assert.equal(
    player.tetheredTeammateId,
    null,
    'clears non-leader tether and refuses to re-acquire while seeking protected leader from behind'
  );

  // When Earned Free Role is unlocked, normal teammate tether resumes
  player.careerFreeRoleUnlocked = true;
  updatePlayerTeammateTether([protectedLeader, randomTeammate, player], dt);
  assert.equal(
    player.tetheredTeammateId,
    'other-mate',
    'normal teammate tether resumes once careerFreeRoleUnlocked disables escort seeking'
  );
});

test('Hydrogen Step 1/4: AUTO suppression, SURGE_SLIP cooldown & side-lock with 0.55m edge unlock, and calm BOXED_IN_ESCAPE', () => {
  const dt = 0.05;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  const frontWheel = makeRider({
    id: 'h-front',
    team: 'Rival A',
    distance: 1002.4,
    speed: 11.5,
    power: 220,
    targetPower: 220,
    lane3dM: 0.0,
  });

  // 1. Human in AUTO (tactical, non-trainer) passive drafting never fires SURGE_SLIP even with sustained +180W surplus
  const autoHuman = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: false,
    controlMode: 'tactical',
    targetRole: 'draft',
    team: 'User Squad',
    distance: 1000.0,
    speed: 11.5,
    power: 420,
    targetPower: 420,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  for (let i = 0; i < 30; i++) {
    autoHuman.desiredPowerWatts = 420;
    autoHuman.power = 420;
    applyBlockedPowerGovernor([frontWheel, autoHuman], { dtSeconds: dt });
  }
  assert.equal(autoHuman.surgeSlipSide ?? 0, 0, 'AUTO passive draft suppresses SURGE_SLIP completely');
  assert.equal(autoHuman.surgeSlipTimerSec ?? 0, 0, 'AUTO passive draft leaves surgeSlipTimerSec at 0');

  // 2. Non-sprinting/non-attacking rider gets a 2.5s re-arm cooldown after slip expires
  const puller = makeRider({
    id: 'h-puller',
    team: 'Rival B',
    targetRole: 'pull',
    distance: 1000.0,
    speed: 11.5,
    power: 420,
    targetPower: 420,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  puller.desiredPowerWatts = 420;
  applyBlockedPowerGovernor([frontWheel, puller], { dtSeconds: dt });
  assert.notEqual(puller.surgeSlipSide ?? 0, 0, 'active pulling rider triggers SURGE_SLIP immediately');

  // Drain slip timer until it expires
  while ((puller.surgeSlipTimerSec ?? 0) > 0) {
    puller.desiredPowerWatts = 420;
    puller.power = 420;
    applyBlockedPowerGovernor([frontWheel, puller], { dtSeconds: dt });
  }
  // During the 2.5s cooldown window, SURGE_SLIP must NOT re-arm
  for (let i = 0; i < 40; i++) {
    puller.desiredPowerWatts = 420;
    puller.power = 420;
    applyBlockedPowerGovernor([frontWheel, puller], { dtSeconds: dt });
    assert.equal(puller.surgeSlipSide ?? 0, 0, 'SURGE_SLIP remains in 2.5s re-arm cooldown');
  }
  // After remaining 0.6s (2.6s total), re-arming is allowed again
  for (let i = 0; i < 14; i++) {
    puller.desiredPowerWatts = 420;
    puller.power = 420;
    applyBlockedPowerGovernor([frontWheel, puller], { dtSeconds: dt });
  }
  assert.notEqual(puller.surgeSlipSide ?? 0, 0, 'SURGE_SLIP can re-arm after 2.5s cooldown');

  // 3. Same-side lock: within 3.0s of last slip, cannot flip opposite side away from edge; unlocks within 0.55m of edge
  const sideLockRider = makeRider({
    id: 'h-sidelock',
    team: 'Rival C',
    targetRole: 'attack',
    distance: 1000.0,
    speed: 11.5,
    power: 460,
    targetPower: 460,
    lane3dM: 0.0,
    draftBenefit: 0.40,
  });
  const sideBlockRight = makeRider({
    id: 'h-wall-r',
    team: 'Rival D',
    distance: 1000.2,
    speed: 11.5,
    power: 220,
    targetPower: 220,
    lane3dM: 0.78,
  });
  const sideBlockLeft = makeRider({
    id: 'h-wall-l',
    team: 'Rival E',
    distance: 1000.2,
    speed: 11.5,
    power: 220,
    targetPower: 220,
    lane3dM: -0.78,
  });
  // Only left is open -> commits to -1
  sideLockRider.desiredPowerWatts = 460;
  applyBlockedPowerGovernor([frontWheel, sideBlockRight, sideLockRider], { dtSeconds: dt });
  assert.equal(sideLockRider.surgeSlipSide, -1, 'initial open left commits to side -1');
  // Now block left and open right away from the road edge -> must NOT flip to +1
  sideLockRider.desiredPowerWatts = 460;
  applyBlockedPowerGovernor([frontWheel, sideBlockLeft, sideLockRider], { dtSeconds: dt });
  assert.equal(sideLockRider.surgeSlipSide, -1, 'same-side lock forbids flipping to +1 away from road edge');
  // Move within 0.55m of the left road edge (halfWidth=3.6m -> -3.2m) -> flip unlocks!
  sideLockRider.lane3dM = -3.2;
  frontWheel.lane3dM = -3.2;
  sideBlockLeft.lane3dM = -3.98;
  sideLockRider.desiredPowerWatts = 460;
  applyBlockedPowerGovernor([frontWheel, sideBlockLeft, sideLockRider], {
    dtSeconds: dt,
    getRoadHalfWidthAtDistance: () => 3.6,
  });
  assert.equal(sideLockRider.surgeSlipSide, 1, 'within 0.55m of road edge unlocks flip to opposite side');

  // 4. AUTO passive human never triggers BOXED_IN_ESCAPE even while boxed in with big watts
  const bFront = makeRider({ id: 'bf', team: 'R1', distance: 1002.4, speed: 11.4, power: 230, targetPower: 230, lane3dM: 0.0 });
  const bLeft = makeRider({ id: 'bl', team: 'R2', distance: 1000.2, speed: 11.4, power: 230, targetPower: 230, lane3dM: -0.78 });
  const bRight = makeRider({ id: 'br', team: 'R3', distance: 1000.2, speed: 11.4, power: 230, targetPower: 230, lane3dM: 0.78 });
  const boxedAuto = makeRider({
    id: 'player-auto-box',
    isPlayer: true,
    isTrainerControlled: false,
    controlMode: 'tactical',
    targetRole: 'draft',
    team: 'User Squad',
    distance: 1000.0,
    speed: 11.4,
    power: 560,
    targetPower: 560,
    lane3dM: 0.0,
    draftBenefit: 0.42,
  });
  for (let i = 0; i < 30; i++) {
    boxedAuto.desiredPowerWatts = 560;
    boxedAuto.power = 560;
    applyBlockedPowerGovernor([bFront, bLeft, bRight, boxedAuto], { dtSeconds: 1 / 30 });
    positioning.update([bFront, bLeft, bRight, boxedAuto], spline, 1 / 30, 20000, false);
  }
  const autoBoxSt = (positioning as unknown as { stateMap: Map<string, { boxEscapeSide: number; boxEscapeCommitSec: number; boxEscapeIntentSec: number; isHumanAutoPassiveDraft: boolean }> }).stateMap.get('player-auto-box')!;
  assert.equal(autoBoxSt.isHumanAutoPassiveDraft, true, 'AUTO passive human flagged properly');
  assert.equal(autoBoxSt.boxEscapeSide, 0, 'AUTO passive human never arms boxEscapeSide');
  assert.equal(autoBoxSt.boxEscapeCommitSec, 0, 'AUTO passive human never commits BOXED_IN_ESCAPE');
  assert.equal(autoBoxSt.boxEscapeIntentSec, 0, 'AUTO passive human never accumulates boxEscapeIntentSec');
  assert.equal(boxedAuto.surgeSlipSide ?? 0, 0, 'AUTO passive human never arms SURGE_SLIP while boxed in');

  // 5. Trainer human BOXED_IN_ESCAPE requires >= boxEscapeIntentSec (0.18s) sustained intent and enters cooldown after expiring
  const posTrainer = new PackPositioning3D();
  const tf = makeRider({ id: 'tf', team: 'R1', distance: 1002.4, speed: 11.4, power: 230, targetPower: 230, lane3dM: 0.0 });
  const tl = makeRider({ id: 'tl', team: 'R2', distance: 1000.2, speed: 11.4, power: 230, targetPower: 230, lane3dM: -0.78 });
  const tr = makeRider({ id: 'tr', team: 'R3', distance: 1000.2, speed: 11.4, power: 230, targetPower: 230, lane3dM: 0.78 });
  const boxedTrainer = makeRider({
    id: 'player-trainer-box',
    isPlayer: true,
    isTrainerControlled: true,
    controlMode: 'tactical',
    targetRole: 'draft',
    team: 'User Squad',
    distance: 1000.0,
    speed: 11.4,
    power: 560,
    targetPower: 560,
    lane3dM: 0.0,
    draftBenefit: 0.42,
  });
  const trainerStateMap = (posTrainer as unknown as { stateMap: Map<string, { boxEscapeSide: number; boxEscapeCommitSec: number; boxEscapeIntentSec: number; boxEscapeCooldownSec: number }> }).stateMap;
  for (let i = 0; i < 3; i++) {
    // 3 * 0.05 = 0.15s < 0.18s
    boxedTrainer.desiredPowerWatts = 560;
    boxedTrainer.power = 230;
    boxedTrainer.isBoxedIn = true;
    posTrainer.update([tf, tl, tr, boxedTrainer], spline, 0.05, 20000, false);
  }
  const tStEarly = trainerStateMap.get('player-trainer-box')!;
  assert.equal(tStEarly.boxEscapeCommitSec, 0, 'BOXED_IN_ESCAPE does not arm before configured sustained intent');
  for (let i = 0; i < 2; i++) {
    // 5 * 0.05 = 0.25s >= 0.18s
    boxedTrainer.desiredPowerWatts = 560;
    boxedTrainer.power = 230;
    boxedTrainer.isBoxedIn = true;
    boxedTrainer.lane3dM = 0.0;
    posTrainer.update([tf, tl, tr, boxedTrainer], spline, 0.05, 20000, false);
  }
  const tStArmed = trainerStateMap.get('player-trainer-box')!;
  assert.ok(tStArmed.boxEscapeCommitSec > 0 && tStArmed.boxEscapeSide !== 0, 'BOXED_IN_ESCAPE arms once intent >= boxEscapeIntentSec');
  // Drain commit timer while keeping rider boxed in -> must arm boxEscapeCooldownSec
  for (let i = 0; i < 20; i++) {
    boxedTrainer.desiredPowerWatts = 560;
    boxedTrainer.power = 230;
    boxedTrainer.isBoxedIn = true;
    boxedTrainer.lane3dM = 0.0;
    posTrainer.update([tf, tl, tr, boxedTrainer], spline, 0.05, 20000, false);
    if (trainerStateMap.get('player-trainer-box')!.boxEscapeCooldownSec > 0) break;
  }
  assert.ok(
    trainerStateMap.get('player-trainer-box')!.boxEscapeCooldownSec > 0.25,
    'BOXED_IN_ESCAPE sets cooldown after commit expires'
  );
});

test('Smooth AI power control: rate-limited blocked-power roll-off, closing-gap taper, and surface crr scaling', () => {
  // 1. Blocked-power roll-off eases self.power smoothly instead of cliffing in 1 tick,
  //    while clamping physioPowerWatts immediately for W' preservation.
  const front = makeRider({ id: 'sp-front', team: 'R1', distance: 1002.1, speed: 9.0, power: 160, targetPower: 160, lane3dM: 0.0 });
  const left = makeRider({ id: 'sp-left', team: 'R2', distance: 1000.1, speed: 9.0, power: 160, targetPower: 160, lane3dM: -0.78 });
  const right = makeRider({ id: 'sp-right', team: 'R3', distance: 1000.1, speed: 9.0, power: 160, targetPower: 160, lane3dM: 0.78 });
  const boxed = makeRider({
    id: 'sp-boxed',
    team: 'R4',
    distance: 1000.0,
    speed: 9.4,
    power: 460,
    targetPower: 460,
    desiredPowerWatts: 460,
    lane3dM: 0.0,
    draftBenefit: 0.45,
    criticalPower: 380,
  });

  applyBlockedPowerGovernor([front, left, right, boxed], { dtSeconds: 1 / 30 });
  assert.equal(boxed.isBlockedPowerGoverned, true, 'boxed rider flagged as governed immediately');
  assert.ok(
    boxed.power > 360 && boxed.power < 460,
    `blocked power eases down smoothly on first tick instead of cliffing (power=${boxed.power.toFixed(1)}W)`
  );
  assert.ok(
    (boxed.physioPowerWatts ?? 999) < 250,
    `physioPowerWatts clamps immediately for W' parity (physio=${boxed.physioPowerWatts}W)`
  );

  for (let i = 0; i < 45; i++) {
    boxed.desiredPowerWatts = 460;
    applyBlockedPowerGovernor([front, left, right, boxed], { dtSeconds: 1 / 30 });
  }
  assert.ok(
    boxed.power < 220,
    `blocked power converges smoothly down over ~1.5s (power=${boxed.power.toFixed(1)}W)`
  );

  // 2. Progressive closing-gap taper begins easing off inside 2.2m tire clearance when approaching faster
  const closing = calculateDraftFollowWattage({
    followerSpeedMps: 10.6,
    leaderSpeedMps: 9.8,
    gapMeters: BIKE_LENGTH + 1.2,
    totalMassKg: 78,
    gradient: 0.01,
    cdaBase: 0.30,
    draftReduction: 0.40,
    posture: 'hoods',
    criticalPower: 380,
  });
  const steady = calculateDraftFollowWattage({
    followerSpeedMps: 9.8,
    leaderSpeedMps: 9.8,
    gapMeters: BIKE_LENGTH + 1.2,
    totalMassKg: 78,
    gradient: 0.01,
    cdaBase: 0.30,
    draftReduction: 0.40,
    posture: 'hoods',
    criticalPower: 380,
  });
  assert.ok(
    closing.desiredAccel < -0.15 && closing.targetWatts < steady.targetWatts,
    `closing inside 2.2m tapers power early (closingAccel=${closing.desiredAccel.toFixed(2)}, closingW=${closing.targetWatts}, steadyW=${steady.targetWatts})`
  );

  // 3. Surface crr scaling raises drafting power on Sterrato vs tarmac
  const tarmac = calculateDraftFollowWattage({
    followerSpeedMps: 9.5,
    leaderSpeedMps: 9.5,
    gapMeters: BIKE_LENGTH + 0.8,
    totalMassKg: 78,
    gradient: 0.01,
    cdaBase: 0.30,
    draftReduction: 0.40,
    posture: 'hoods',
    criticalPower: 380,
    crr: 0.0045,
  });
  const sterrato = calculateDraftFollowWattage({
    followerSpeedMps: 9.5,
    leaderSpeedMps: 9.5,
    gapMeters: BIKE_LENGTH + 0.8,
    totalMassKg: 78,
    gradient: 0.01,
    cdaBase: 0.30,
    draftReduction: 0.40,
    posture: 'hoods',
    criticalPower: 380,
    crr: 0.0070,
  });
  assert.ok(
    sterrato.targetWatts > tarmac.targetWatts + 10,
    `sterrato crr raises steady draft power above tarmac (sterrato=${sterrato.targetWatts}W, tarmac=${tarmac.targetWatts}W)`
  );
});

test('Safe orderly peloton: no phantom Sterrato breakout, gentle brake feathering, and no false MOVING UP on governed roll-off', () => {
  // 1. Governed rider on Sterrato matching steady gravel speed must NOT trigger phantom wheel-lock breakout
  const gravelLead = makeRider({
    id: 'gravel-lead',
    team: 'R1',
    distance: 1002.6,
    speed: 9.0,
    power: 215,
    targetPower: 215,
    desiredPowerWatts: 215,
    lane3dM: 0.0,
    draftBenefit: 0.0,
    currentCrr: 0.0070,
    lastAccelMps2: 0.0,
  });
  const gravelFollow = makeRider({
    id: 'gravel-follow',
    team: 'R2',
    distance: 1000.0,
    speed: 9.0,
    power: 165,
    targetPower: 185,
    desiredPowerWatts: 185, // higher gravel holding watts, still steady pace
    isBlockedPowerGoverned: true,
    lane3dM: 0.0,
    draftBenefit: 0.42,
    currentCrr: 0.0070,
    lastAccelMps2: 0.0,
  });
  for (let i = 0; i < 20; i++) {
    apply3DSoftWheelLockAndBlocking([gravelLead, gravelFollow], 1 / 30, {
      getCrrAtDistance: () => 0.0070,
    });
  }
  assert.equal(
    gravelFollow.isWheelLocked3D,
    true,
    'steady Sterrato follower stays wheel-locked with zero phantom tarmac-crr breakout'
  );
  assert.equal(
    gravelFollow.wheelLockBreakoutTimer ?? 0,
    0,
    'zero false breakout timer on Sterrato'
  );

  // 2. Calm wheel-locked follower closing inside 1.65m feathers brakes gently (0 < feather <= 0.80 m/s^2)
  const slowLead = makeRider({
    id: 'feather-lead',
    team: 'R1',
    distance: 1002.7,
    speed: 9.0,
    power: 190,
    targetPower: 190,
    desiredPowerWatts: 190,
    lane3dM: 0.0,
  });
  const closingFollow = makeRider({
    id: 'feather-follow',
    team: 'R2',
    distance: 1000.0, // wheelGap = 0.95m (inside 1.65m)
    speed: 9.55,      // closing at 0.55 m/s
    power: 150,
    targetPower: 150,
    desiredPowerWatts: 150,
    targetRole: 'draft',
    isMovingUp: false,
    lane3dM: 0.0,
    draftBenefit: 0.45,
  });
  for (let i = 0; i < 12; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, closingFollow], 1 / 30);
  }
  const feather = closingFollow.packFeatherBrakeDecelMps2 ?? 0;
  assert.ok(
    feather > 0.05 && feather <= 0.80,
    `closing draft rider feathers brakes gently (feather=${feather.toFixed(3)} m/s^2)`
  );

  // Once matched/opening, feather brake decays cleanly back down
  closingFollow.speed = 8.95;
  for (let i = 0; i < 20; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, closingFollow], 1 / 30);
  }
  assert.ok(
    (closingFollow.packFeatherBrakeDecelMps2 ?? 0) < feather * 0.25,
    `feather brake decays cleanly once gap stops closing (decayed=${(closingFollow.packFeatherBrakeDecelMps2 ?? 0).toFixed(3)})`
  );

  // Trainer-connected player must NOT receive automated in-draft brake feathering
  const trainerFollow = makeRider({
    id: 'feather-trainer',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    distance: 1000.0,
    speed: 9.55,
    power: 150,
    targetPower: 150,
    desiredPowerWatts: 150,
    targetRole: 'draft',
    isMovingUp: false,
    lane3dM: 0.0,
    draftBenefit: 0.45,
  });
  for (let i = 0; i < 12; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, trainerFollow], 1 / 30);
  }
  assert.equal(
    trainerFollow.packFeatherBrakeDecelMps2 ?? 0,
    0,
    'trainer-connected player never receives automated in-draft brake feathering'
  );

  // 3. Passive draft rider rolling off under isBlockedPowerGoverned does NOT flip MOVING UP
  const pos = new PackPositioning3D();
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const pack: RiderState[] = [];
  for (let i = 0; i < 14; i++) {
    pack.push(
      makeRider({
        id: `rolloff-${i}`,
        team: `Team ${i % 4}`,
        distance: 5000 - i * 1.8,
        speed: 9.2,
        power: 170,
        targetPower: 170,
        desiredPowerWatts: 170,
        targetRole: 'draft',
        lane3dM: (i % 2) * 0.8,
        draftBenefit: 0.42,
      })
    );
  }
  const rollingOff = pack[5];
  rollingOff.isBlockedPowerGoverned = true;
  rollingOff.desiredPowerWatts = 235;
  rollingOff.power = 180; // +55W governed roll-off delta
  rollingOff.lastAccelMps2 = 0.35; // residual coast-down accel
  rollingOff.positioningUrgency = 0.85; // tense Sterrato sector!
  for (let i = 0; i < 20; i++) {
    pos.update(pack, spline, 1 / 30, 20000, false);
  }
  const stRoll = pos.getRiderSpatialState(rollingOff.id)!;
  assert.equal(
    stRoll.isMovingUp,
    false,
    'passive governed roll-off on tense Sterrato sector must not falsely trigger MOVING UP'
  );
  assert.equal(
    stRoll.isPushingThroughTraffic,
    false,
    'passive governed roll-off with +55W delta must not flag isPushingThroughTraffic'
  );
});

test('Light corner braking preserves pedaling-in-the-wheels power floor instead of cliffing to 0W', () => {
  const lead = makeRider({
    id: 'light-brake-lead',
    distance: 5002.4,
    speed: 14.2,
    power: 180,
    targetPower: 180,
    currentGradient: 0.014,
    isBraking: true,
    brakeIntensity: 0.12, // light corner moderation, below hard-braking cutoff
    lane3dM: 0,
  });
  const follower = makeRider({
    id: 'light-brake-follow',
    isPlayer: true,
    controlMode: 'tactical',
    distance: 5000.0,
    speed: 14.8,
    power: 320,
    targetPower: 320,
    desiredPowerWatts: 320,
    criticalPower: 340,
    draftBenefit: 0.62,
    currentGradient: 0.014,
    lane3dM: 0,
  });
  for (let i = 0; i < 6; i++) {
    applyBlockedPowerGovernor([lead, follower], { dtSeconds: 1 / 30 });
  }
  assert.ok(
    follower.power >= 120,
    `expected light corner braking to roll off smoothly and keep a realistic pedal floor (>=120W), got ${follower.power.toFixed(1)}W`
  );
});

test('Trainer Auto Brake Feathering enables gentle in-draft braking, holds small ripples, and breaks out on stronger surges or steering', () => {
  const slowLead = makeRider({
    id: 'opt-feather-lead',
    team: 'R1',
    distance: 1002.7,
    speed: 9.0,
    power: 190,
    targetPower: 190,
    desiredPowerWatts: 190,
    lane3dM: 0.0,
  });
  const trainerFollow = makeRider({
    id: 'opt-feather-trainer',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    distance: 1000.0, // wheelGap = 0.95m (inside 1.65m)
    speed: 9.55,      // closing at 0.55 m/s
    power: 150,
    targetPower: 150,
    desiredPowerWatts: 150,
    targetRole: 'draft',
    isMovingUp: false,
    lane3dM: 0.0,
    draftBenefit: 0.45,
  });

  // With playerAutoBrakeFeathering: true, trainer rider smoothly feathers brakes to hold the wheel
  for (let i = 0; i < 12; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, trainerFollow], 1 / 30, {
      playerAutoBrakeFeathering: true,
    });
  }
  const featherOn = trainerFollow.packFeatherBrakeDecelMps2 ?? 0;
  assert.ok(
    featherOn > 0.05 && featherOn <= 0.80,
    `expected trainer rider with Auto Brake Feathering ON to feather brakes (got ${featherOn.toFixed(3)} m/s^2)`
  );
  assert.equal(trainerFollow.isWheelLocked3D, true, 'trainer rider stays wheel-locked while gently closing');

  // Small acceleration ripple (0.08 m/s^2 — above 0.055 OFF gate, below 0.12 ON gate) stays locked when ON
  trainerFollow.speed = 9.05;
  trainerFollow.lastAccelMps2 = 0.08;
  slowLead.lastAccelMps2 = 0.0;
  for (let i = 0; i < 10; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, trainerFollow], 1 / 30, {
      playerAutoBrakeFeathering: true,
    });
  }
  assert.equal(
    trainerFollow.isWheelLocked3D,
    true,
    '0.08 m/s^2 small accel ripple stays locked when Auto Brake Feathering is ON'
  );

  // Stronger acceleration surge (0.14 m/s^2 >= 0.12 ON gate) breaks out cleanly after 0.16s
  trainerFollow.lastAccelMps2 = 0.14;
  for (let i = 0; i < 8; i++) {
    apply3DSoftWheelLockAndBlocking([slowLead, trainerFollow], 1 / 30, {
      playerAutoBrakeFeathering: true,
    });
  }
  assert.equal(
    trainerFollow.isWheelLocked3D,
    false,
    '0.14 m/s^2 deliberate surge breaks out cleanly even with Auto Brake Feathering ON'
  );

  // Surge-to-Slip power gate: +30W surplus holds wheel when ON (< 50W), while +120W sustained >= 0.45s breaks out
  const blocker = makeRider({
    id: 'opt-slip-blk',
    team: 'Rival',
    distance: 1002.4,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
  });
  const player = makeRider({
    id: 'opt-slip-player',
    isPlayer: true,
    isTrainerControlled: true,
    team: 'User Squad',
    distance: 1000.0,
    speed: 11.5,
    power: 250,
    targetPower: 250,
    lane3dM: 0.02,
    draftBenefit: 0.40,
  });

  // First let's test a 0.30s high surge (< 0.45s sustain gate when ON) -> must NOT fire yet
  for (let i = 0; i < 6; i++) {
    player.desiredPowerWatts = 460;
    player.power = 460;
    applyBlockedPowerGovernor([blocker, player], {
      dtSeconds: 0.05,
      playerAutoBrakeFeathering: true,
    });
  }
  assert.equal(
    player.surgeSlipSide ?? 0,
    0,
    '0.30s surge stays in the wheel (< 0.45s sustain gate when Auto Brake Feathering is ON)'
  );

  // Continuing past 0.45s triggers Surge-to-Slip pass cleanly
  for (let i = 0; i < 5; i++) {
    player.desiredPowerWatts = 460;
    player.power = 460;
    applyBlockedPowerGovernor([blocker, player], {
      dtSeconds: 0.05,
      playerAutoBrakeFeathering: true,
    });
  }
  assert.notEqual(
    player.surgeSlipSide ?? 0,
    0,
    'sustained >= 0.45s strong surge triggers Surge-to-Slip pass with Auto Brake Feathering ON'
  );
});

test('Pass 2A: faster rider pulling away in forward cone never clamps slower rider power', () => {
  const slowRider = makeRider({
    id: 'p2a-slow',
    isPlayer: true,
    controlMode: 'manual',
    isTrainerControlled: false,
    team: 'User Squad',
    distance: 1000.0,
    speed: 2.2, // ~8 km/h stalled on climb
    power: 550,
    targetPower: 550,
    desiredPowerWatts: 550,
    currentGradient: 0.072,
    lane3dM: 0.0,
  });
  const fastOvertaker = makeRider({
    id: 'p2a-fast',
    team: 'Rival 1',
    distance: 1002.1, // wheelGap = 0.35m ahead in seam cone
    speed: 5.0, // 18 km/h, pulling away fast
    power: 390,
    targetPower: 390,
    currentGradient: 0.072,
    lane3dM: 0.25,
  });
  const leftWall = makeRider({
    id: 'p2a-lwall',
    team: 'Rival 2',
    distance: 1000.5,
    speed: 3.5,
    lane3dM: -0.75,
  });
  const rightWall = makeRider({
    id: 'p2a-rwall',
    team: 'Rival 3',
    distance: 1000.5,
    speed: 3.5,
    lane3dM: 0.75,
  });

  applyBlockedPowerGovernor([slowRider, fastOvertaker, leftWall, rightWall], {
    dtSeconds: 1 / 30,
  });
  assert.equal(slowRider.isBlockedPowerGoverned, false, 'faster rider pulling away must not trigger power clamp');
  assert.equal(slowRider.power, 550, 'full 550W remains available when only faster traffic is ahead');
});

test('Pass 2A: 550W player moving up on Center does not auto-tether and Pilot inversion cannot mutually decel-lock', () => {
  const teammate = makeRider({
    id: 'p2a-mate',
    team: 'User Squad',
    isUserTeam: true,
    distance: 1002.4,
    speed: 4.5,
    power: 280,
    targetPower: 280,
    currentGradient: 0.072,
    lane3dM: 0.0,
  });
  const player = makeRider({
    id: 'p2a-player',
    isPlayer: true,
    controlMode: 'manual',
    isTrainerControlled: false,
    team: 'User Squad',
    isUserTeam: true,
    isMovingUp: true,
    distance: 1000.0,
    speed: 4.7,
    power: 550,
    targetPower: 550,
    desiredPowerWatts: 550,
    currentGradient: 0.072,
    lane3dM: 0.02,
    draftBenefit: 0.35,
  });
  applyBlockedPowerGovernor([teammate, player], { dtSeconds: 1 / 30 });
  assert.equal(
    player.tetheredTeammateId ?? null,
    null,
    '550W moving-up player on Center must not auto-tether to slower teammate ahead'
  );

  // Momentary Pilot inversion: leader carries slightly ahead of pilot (dAhead = -0.25m)
  const pilot = makeRider({
    id: 'p2a-pilot',
    isPlayer: true,
    controlMode: 'manual',
    isTrainerControlled: false,
    team: 'User Squad',
    isUserTeam: true,
    pilotedLeaderId: 'p2a-leader',
    distance: 1000.0,
    speed: 4.2,
    power: 550,
    targetPower: 550,
    desiredPowerWatts: 550,
    currentGradient: 0.072,
    lane3dM: 0.0,
  });
  const leader = makeRider({
    id: 'p2a-leader',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'leader',
    pilotedByRiderId: 'p2a-pilot',
    distance: 1000.25,
    speed: 4.1,
    power: 320,
    targetPower: 320,
    currentGradient: 0.072,
    lane3dM: 0.05,
  });
  applyBlockedPowerGovernor([pilot, leader], { dtSeconds: 1 / 30 });
  assert.equal(pilot.isBlockedPowerGoverned, false, 'pilot must never be power-clamped against own pilotedLeaderId');
  assert.equal(pilot.power, 550);

  const pos = new PackPositioning3D();
  const spline = new CourseSpline3D(FLAT_ROUTE);
  pos.update([pilot, leader], spline, 1 / 30, 20000, false);
  assert.equal(
    pos.getRiderSpatialState('p2a-leader')!.isPilotedLeader,
    false,
    'inverted pilot-behind-leader must not latch isPilotedLeader ahead of pilot wheel'
  );
});

test('Checkpoint 2B-1: straight-road left-edge pinch move-up produces zero teleports and zero >=0.80m/0.40s lateral snaps', () => {
  const pos = new PackPositioning3D();
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const dt = 1 / 60;
  const totalTicks = Math.round(12.0 / dt);
  const warmupTicks = Math.round(1.0 / dt);
  const riderCount = 22;

  const sampleUsableHalfWidthM = (dM: number): number => {
    if (dM <= 180) return 3.15;
    if (dM >= 220) return 1.75;
    const t = (dM - 180) / 40;
    return 3.15 + (1.75 - 3.15) * t;
  };

  const riders: RiderState[] = [];
  for (let i = 0; i < 19; i++) {
    const row = Math.floor(i / 3);
    const col = i % 3;
    const lane = -0.95 + col * 0.95;
    riders.push(
      makeRider({
        id: `pinch-pack-${i}`,
        team: `Team-${i % 4}`,
        distance: 140 - row * 2.15,
        speed: 12.5,
        power: 280,
        targetPower: 280,
        currentGradient: 0,
        lane3dM: lane,
        targetRole: 'draft',
      })
    );
  }
  for (let s = 0; s < 3; s++) {
    riders.push(
      makeRider({
        id: `pinch-surge-${s}`,
        team: 'Surge-Squad',
        distance: 126 + s * 2.2,
        speed: 13.5,
        power: 430,
        targetPower: 430,
        currentGradient: 0,
        isMovingUp: true,
        lane3dM: -2.55 + s * 0.16,
        targetRole: 'draft',
      })
    );
  }

  const HIST_LEN = 25;
  const laneRing = new Float64Array(riderCount * HIST_LEN);
  const laneRingCount = new Int32Array(riderCount);
  let teleports = 0;
  let snaps = 0;
  let worstInfo = '';

  for (let tick = 0; tick < totalTicks; tick++) {
    for (let i = 0; i < riderCount; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    pos.update(riders, spline, dt, 20000, false, undefined, null, null, sampleUsableHalfWidthM, 0);

    const slot = tick % HIST_LEN;
    for (let i = 0; i < riderCount; i++) {
      const r = riders[i];
      const st = pos.getRiderSpatialState(r.id);
      if (!st) continue;
      r.lane3dM = st.renderLaneM;
      const baseOff = i * HIST_LEN;
      laneRing[baseOff + slot] = st.renderLaneM;
      const filled = laneRingCount[i] + 1;
      laneRingCount[i] = filled;
      if (tick < warmupTicks) continue;

      const dR1 = Math.abs(st.renderLaneM - st.prevRenderLaneM);
      const dS1 = Math.abs(st.laneM - st.prevLaneM);
      if (dR1 > 0.08 || dS1 > 0.10) {
        teleports++;
        if (!worstInfo) {
          worstInfo = `teleport ${r.id} t=${(tick * dt).toFixed(2)} dR1=${dR1.toFixed(3)} dS1=${dS1.toFixed(3)}`;
        }
      }
      const lookback = Math.min(24, filled - 1);
      let maxD04 = 0;
      for (let k = 1; k <= lookback; k++) {
        const d = Math.abs(st.renderLaneM - laneRing[baseOff + ((tick - k + HIST_LEN) % HIST_LEN)]);
        if (d > maxD04) maxD04 = d;
      }
      if (maxD04 >= 0.80 || Math.abs(st.renderLaneVelMps) > 1.80 || Math.abs(st.latAccelMps2) > 4.50) {
        snaps++;
        if (!worstInfo) {
          worstInfo = `snap ${r.id} t=${(tick * dt).toFixed(2)} d04=${maxD04.toFixed(3)} v=${st.renderLaneVelMps.toFixed(2)} a=${st.latAccelMps2.toFixed(2)}`;
        }
      }
    }
  }

  assert.equal(teleports, 0, `expected 0 straight-road teleports, got ${teleports} (${worstInfo})`);
  assert.equal(snaps, 0, `expected 0 straight-road lateral snaps, got ${snaps} (${worstInfo})`);
});

test('Checkpoint 3A: inelastic zero-bounce shoulder rub separates cleanly without overshoot or ripple into adjacent rider', () => {
  const pos = new PackPositioning3D();
  const straightRoute: CourseRoute = {
    ...FLAT_ROUTE,
    id: 'checkpoint-3a-straight',
    totalDistanceKm: 4,
    gpxTrackPoints: Array.from({ length: 41 }, (_, idx) => ({
      lat: 45.0,
      lon: 6.0 + (idx * 100) / (111194.9266 * Math.cos((45 * Math.PI) / 180)),
      ele: 100,
      cumulativeDistanceMeters: idx * 100,
    })),
  };
  const spline = new CourseSpline3D(straightRoute);
  const dt = 1 / 60;

  // Build a straight-road peloton (3 rows ahead + our 3-rider test row: A, B converging into a
  // close shoulder rub while C rides calmly in the adjacent lane on the right side of the pack).
  const buildPeloton = () => {
    const arr: RiderState[] = [];
    const frontLanes = [-1.26, -0.42, 0.42, 1.42];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < frontLanes.length; col++) {
        arr.push(
          makeRider({
            id: `pack-lead-${row}-${col}`,
            team: `Team-${col}`,
            distance: 206.6 - row * 2.2,
            speed: 12.0,
            power: 260,
            targetPower: 260,
            currentGradient: 0,
            lane3dM: frontLanes[col],
            targetRole: 'draft',
          })
        );
      }
    }
    arr.push(
      makeRider({
        id: 'rub-a',
        team: 'Team-1',
        distance: 200.0,
        speed: 12.0,
        power: 260,
        targetPower: 260,
        currentGradient: 0,
        lane3dM: -0.42,
        targetRole: 'draft',
      }),
      makeRider({
        id: 'rub-b',
        team: 'Team-2',
        distance: 200.0,
        speed: 12.0,
        power: 260,
        targetPower: 260,
        currentGradient: 0,
        lane3dM: 0.42,
        targetRole: 'draft',
      }),
      makeRider({
        id: 'rub-c',
        team: 'Team-3',
        distance: 200.0,
        speed: 12.0,
        power: 260,
        targetPower: 260,
        currentGradient: 0,
        lane3dM: 1.42,
        targetRole: 'draft',
      })
    );
    return arr;
  };

  const riders = buildPeloton();
  const ctrlPos = new PackPositioning3D();
  const ctrlRiders = buildPeloton();

  // Settle both pelotons identically for 4.0 s
  const settleTicks = Math.round(4.0 / dt);
  for (let tick = 0; tick < settleTicks; tick++) {
    for (const r of riders) r.distance += r.speed * dt;
    for (const r of ctrlRiders) r.distance += r.speed * dt;
    pos.update(riders, spline, dt, 20000, false);
    ctrlPos.update(ctrlRiders, spline, dt, 20000, false);
  }

  const stA = pos.getRiderSpatialState('rub-a')! as any;
  const stB = pos.getRiderSpatialState('rub-b')! as any;
  const stC = pos.getRiderSpatialState('rub-c')! as any;
  const ctrlC = ctrlPos.getRiderSpatialState('rub-c')! as any;

  // Converge A and B inward toward their midpoint into a close shoulder rub
  const initialCLane = stC.renderLaneM;
  const rubCenter = 0.5 * (stA.renderLaneM + stB.renderLaneM);
  stA.laneM = rubCenter - 0.36;
  stA.renderLaneM = rubCenter - 0.36;
  stA.prevLaneM = rubCenter - 0.36;
  stA.prevRenderLaneM = rubCenter - 0.36;
  stA.laneVelMps = 0.45;
  stA.renderLaneVelMps = 0.45;

  stB.laneM = rubCenter + 0.36;
  stB.renderLaneM = rubCenter + 0.36;
  stB.prevLaneM = rubCenter + 0.36;
  stB.prevRenderLaneM = rubCenter + 0.36;
  stB.laneVelMps = -0.45;
  stB.renderLaneVelMps = -0.45;

  let minABSep = Infinity;
  let maxABSepAfterContact = 0;
  let maxOutwardReboundVel = 0;
  let maxCausalCRippleM = 0;
  let maxOutwardCRippleM = 0;
  let contactResolvedTick = -1;

  const totalTicks = Math.round(2.5 / dt);
  for (let tick = 0; tick < totalTicks; tick++) {
    for (const r of riders) r.distance += r.speed * dt;
    for (const r of ctrlRiders) r.distance += r.speed * dt;
    pos.update(riders, spline, dt, 20000, false);
    ctrlPos.update(ctrlRiders, spline, dt, 20000, false);

    const sepAB = Math.abs(stB.renderLaneM - stA.renderLaneM);
    if (tick >= 12) {
      if (sepAB < minABSep) minABSep = sepAB;
    }
    if (sepAB >= 0.72 && contactResolvedTick < 0) {
      contactResolvedTick = tick;
    }
    if (contactResolvedTick >= 0) {
      if (sepAB > maxABSepAfterContact) maxABSepAfterContact = sepAB;
      const dirAB = stB.renderLaneM >= stA.renderLaneM ? 1 : -1;
      const relSepVel = (stB.renderLaneVelMps - stA.renderLaneVelMps) * dirAB;
      if (relSepVel > maxOutwardReboundVel) maxOutwardReboundVel = relSepVel;
    }

    const causalRipple = Math.abs(stC.renderLaneM - ctrlC.renderLaneM);
    if (causalRipple > maxCausalCRippleM) maxCausalCRippleM = causalRipple;
    const outwardRipple = stC.renderLaneM - initialCLane;
    if (outwardRipple > maxOutwardCRippleM) maxOutwardCRippleM = outwardRipple;
  }

  const finalSepAB = Math.abs(stB.renderLaneM - stA.renderLaneM);
  const minBufferM = 0.82;

  // (a) Clean separation with zero hard-core overlap spike
  assert.ok(
    minABSep >= 0.46,
    `expected clean shoulder separation with no hard-core overlap spike (>= 0.46m), got minABSep=${minABSep.toFixed(3)}m`
  );
  assert.ok(
    finalSepAB >= 0.62,
    `expected settled separation >= 0.62m (clear of 0.48m hard-core envelope), got finalSepAB=${finalSepAB.toFixed(3)}m`
  );
  // (b) Zero outward velocity rebound / overshoot past minBuffer + 0.15m
  assert.ok(
    maxABSepAfterContact <= minBufferM + 0.15,
    `expected zero overshoot past ${(minBufferM + 0.15).toFixed(2)}m, got maxABSep=${maxABSepAfterContact.toFixed(3)}m`
  );
  assert.ok(
    maxOutwardReboundVel <= 0.35,
    `expected zero outward bounce velocity rebound (<= 0.35 m/s), got ${maxOutwardReboundVel.toFixed(3)} m/s`
  );
  // (c) Zero ripple into third adjacent rider C compared to paired control without A/B rub
  assert.ok(
    maxCausalCRippleM <= 0.08,
    `expected zero causal ripple into third adjacent rider C (<= 0.08m vs control), got ${maxCausalCRippleM.toFixed(3)}m`
  );
});


