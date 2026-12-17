import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, RiderState } from './types.ts';
import {
  computeRealistic3DDraft,
  updatePelotonAccordionTax,
} from './drafting.ts';
import { stepPhysics } from './physics.ts';
import { PELOTON_POSITIONING_CONFIG } from './pelotonPositioningConfig.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

const FLAT_ROUTE: CourseRoute = {
  id: 'phase3-flat-route',
  name: 'Phase 3 Flat Route',
  description: '20km flat tarmac course for accordion & wind tests',
  totalDistanceKm: 20,
  totalAscentMeters: 20,
  maxGradient: 0.01,
  sectors: [
    {
      id: 's1',
      name: 'Flat Boulevards',
      startKm: 0,
      endKm: 20,
      description: 'Wide flat tarmac',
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
    distance: overrides.distance ?? 2000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 280,
    targetPower: overrides.targetPower ?? 280,
    desiredPowerWatts: overrides.desiredPowerWatts ?? overrides.targetPower ?? overrides.power ?? 280,
    cadence: 92,
    heartRate: 150,
    criticalPower: overrides.criticalPower ?? 380,
    wPrimeMax: overrides.wPrimeMax ?? 20000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    maxSprintPower: 1150,
    weightKg: 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.30,
    posture: 'drops',
    draftBenefit: overrides.draftBenefit ?? 0.35,
    laneOffset: overrides.laneOffset ?? 0,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM,
    currentGradient: overrides.currentGradient ?? 0,
    glycogen: 100,
    hydration: 100,
    isBonked: false,
    fatigue: 0,
    isBraking: overrides.isBraking ?? false,
    brakeIntensity: overrides.brakeIntensity ?? 0,
    isCornerCoasting: false,
    hasFinished: false,
    targetRole: overrides.targetRole ?? 'draft',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    lastAccelMps2: overrides.lastAccelMps2 ?? 0,
    ...overrides,
  } as RiderState;
}

test('Phase 3.1: Symmetric accordion tax penalizes rear-third AI and human riders on surges while sparing front riders & small groups', () => {
  const cfg = PELOTON_POSITIONING_CONFIG.accordion;

  // Build a 24-rider pack spaced 1.2m apart; place human player at rank 22 (rear third) and AI peer at rank 23.
  const riders: RiderState[] = [];
  for (let i = 0; i < 24; i++) {
    riders.push(
      makeRider({
        id: i === 22 ? 'player' : `ai-${i}`,
        isPlayer: i === 22,
        distance: 5000 - i * 1.2,
        speed: 12.2,
        lastAccelMps2: 0.04, // steady cruising below triggerAccelMps2 (0.18)
      }),
    );
  }

  // 1. Steady cruising -> zero accordion tax for everyone
  updatePelotonAccordionTax(riders, 0.1);
  for (const r of riders) {
    assert.equal(r.accordionSurgeDragMultiplier, 1.0, `Expected 1.0 during steady cruising for ${r.id}`);
  }

  // 2. Front surges sharply (0.40 m/s^2) -> front safe riders remain 1.0; rear AI & human riders pay symmetric drag tax
  for (let i = 0; i < 6; i++) {
    riders[i].lastAccelMps2 = 0.40;
  }
  updatePelotonAccordionTax(riders, 0.1);

  assert.equal(riders[0].accordionSurgeDragMultiplier, 1.0, 'Front leader should pay zero accordion tax');
  assert.equal(riders[10].accordionSurgeDragMultiplier, 1.0, 'Top-15 rider should pay zero accordion tax');

  const rearHuman = riders[22];
  const rearAi = riders[23];
  assert.ok(
    (rearHuman.accordionSurgeDragMultiplier ?? 1) >= 1.03 &&
      (rearHuman.accordionSurgeDragMultiplier ?? 1) <= 1 + cfg.maxSurgeDragMultiplier + 1e-6,
    `Expected rear human accordion multiplier in [1.03, ${1 + cfg.maxSurgeDragMultiplier}], got ${rearHuman.accordionSurgeDragMultiplier}`,
  );
  assert.ok(
    (rearAi.accordionSurgeDragMultiplier ?? 1) >= (rearHuman.accordionSurgeDragMultiplier ?? 1),
    `Expected deeper rear AI rider (${rearAi.accordionSurgeDragMultiplier}) >= rear human (${rearHuman.accordionSurgeDragMultiplier})`,
  );

  // 3. Verify physics integration: at identical watts & draft, rear rider with accordion tax accelerates slower
  const frontStep = stepPhysics({
    powerWatts: 360,
    speedMps: 12.5,
    totalMassKg: 77.2,
    cdaBase: 0.30,
    posture: 'drops',
    gradient: 0,
    draftReduction: 0.45,
    dtSeconds: 1.0,
    accordionDragMultiplier: riders[5].accordionSurgeDragMultiplier,
  });
  const rearStep = stepPhysics({
    powerWatts: 360,
    speedMps: 12.5,
    totalMassKg: 77.2,
    cdaBase: 0.30,
    posture: 'drops',
    gradient: 0,
    draftReduction: 0.45,
    dtSeconds: 1.0,
    accordionDragMultiplier: rearHuman.accordionSurgeDragMultiplier,
  });
  assert.ok(
    rearStep.nextSpeedMps < frontStep.nextSpeedMps,
    `Expected accordion tax to increase aero cost at equal watts (rear=${rearStep.nextSpeedMps.toFixed(4)} < front=${frontStep.nextSpeedMps.toFixed(4)})`,
  );

  // 4. Small 6-rider breakaway (< minPackSize=12) gets zero accordion tax even on a hard surge
  const breakaway: RiderState[] = [];
  for (let i = 0; i < 6; i++) {
    breakaway.push(
      makeRider({
        id: `brk-${i}`,
        distance: 6000 - i * 1.4,
        speed: 13.0,
        lastAccelMps2: 0.45,
      }),
    );
  }
  updatePelotonAccordionTax(breakaway, 0.1);
  for (const r of breakaway) {
    assert.equal(r.accordionSurgeDragMultiplier, 1.0, `Small breakaway rider ${r.id} should not pay peloton accordion tax`);
  }
});

test('Phase 3.2: Corner-braking double-penalty guard attenuates accordion tax after recent corridor braking and decays cleanly', () => {
  const cfg = PELOTON_POSITIONING_CONFIG.accordion;

  const riders: RiderState[] = [];
  for (let i = 0; i < 24; i++) {
    riders.push(
      makeRider({
        id: `r-${i}`,
        distance: 4000 - i * 1.1,
        speed: 11.8,
        lastAccelMps2: i < 5 ? 0.42 : 0.10,
      }),
    );
  }

  // Rider 22 (clean) vs Rider 23 (just underwent heavy CorneringPhysicsSolver corridor braking)
  const cleanRear = riders[22];
  const brakedRear = riders[23];
  brakedRear.isBraking = true;
  brakedRear.brakeIntensity = 0.85;

  updatePelotonAccordionTax(riders, 0.1);

  const cleanMult = cleanRear.accordionSurgeDragMultiplier ?? 1;
  const brakedMult = brakedRear.accordionSurgeDragMultiplier ?? 1;

  assert.ok(
    cleanMult > 1.04,
    `Expected unbraked rear rider to pay meaningful accordion tax (>1.04), got ${cleanMult.toFixed(4)}`,
  );
  assert.ok(
    brakedMult < 1.028 && brakedMult < cleanMult - 0.015,
    `Expected recently corner-braked rear rider to be attenuated (<1.028 and well below clean ${cleanMult.toFixed(4)}), got ${brakedMult.toFixed(4)}`,
  );

  // Stop braking and advance past cornerExitWindowSec using dt <= 0.25s steps -> attenuation decays cleanly
  brakedRear.isBraking = false;
  brakedRear.brakeIntensity = 0;
  for (let s = 0; s < Math.ceil(cfg.cornerExitWindowSec / 0.2) + 2; s++) {
    updatePelotonAccordionTax(riders, 0.2);
  }

  const postDecayMult = brakedRear.accordionSurgeDragMultiplier ?? 1;
  assert.ok(
    postDecayMult >= cleanMult,
    `Expected accordion tax to fully recover after cornerExitWindowSec (${postDecayMult.toFixed(4)} >= ${cleanMult.toFixed(4)})`,
  );
});

test('Phase 3.3: Draft vs. Freedom — outside passing lane caps stray flank wash, while direct wheel-tuck keeps slipstream', () => {
  const cfg = PELOTON_POSITIONING_CONFIG.accordion;
  const spline = new CourseSpline3D(FLAT_ROUTE);
  const positioning = new PackPositioning3D();

  // Build a 16-rider core peloton clustered inside [-1.4m, +1.0m]
  const riders: RiderState[] = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const idx = row * 4 + col;
      riders.push(
        makeRider({
          id: `pack-${idx}`,
          team: `Team ${col}`,
          distance: 3000 - row * 2.1,
          dist3dM: 3000 - row * 2.1,
          lane3dM: -1.2 + col * 0.72, // spans [-1.2, +0.96]
          speed: 12.2,
          power: 260,
          targetPower: 260,
        }),
      );
    }
  }

  // Deep-pack human rider tucked inside the sheltered envelope behind row 1
  const shelteredRider = makeRider({
    id: 'sheltered',
    isPlayer: true,
    team: 'User Team',
    isUserTeam: true,
    distance: 2995.8,
    dist3dM: 2995.8,
    lane3dM: -0.45,
    speed: 12.2,
    power: 220,
    targetPower: 220,
    draftBenefit: 0,
  });

  // Exposed rider stepped wide into the outside passing lane (no rider directly ahead in that lane)
  const exposedOutsideRider = makeRider({
    id: 'outside-exposed',
    team: 'Rival X',
    distance: 2995.8,
    dist3dM: 2995.8,
    lane3dM: 2.95,
    speed: 12.2,
    power: 330,
    targetPower: 330,
    draftBenefit: 0,
  });

  // Two-rider sprint/leadout mini-train moving up in the outside passing lane:
  // leadout is exposed at +2.25m, follower sits 1.8m directly behind at +2.25m
  const outsideLeadout = makeRider({
    id: 'outside-leadout',
    team: 'User Team',
    isUserTeam: true,
    distance: 2997.9,
    dist3dM: 2997.9,
    lane3dM: 2.25,
    speed: 12.4,
    power: 360,
    targetPower: 360,
    draftBenefit: 0,
  });
  const outsideFollower = makeRider({
    id: 'outside-follower',
    team: 'User Team',
    isUserTeam: true,
    distance: 2996.1,
    dist3dM: 2996.1,
    lane3dM: 2.25,
    speed: 12.4,
    power: 310,
    targetPower: 310,
    draftBenefit: 0,
  });

  const allRiders = [...riders, shelteredRider, exposedOutsideRider, outsideLeadout, outsideFollower];

  // Run one PackPositioning3D tick to verify packEnvMinM / packEnvMaxM syncing on riders,
  // then explicitly restore test lane positions to isolate the 3D draft contrast cleanly.
  positioning.update(allRiders, spline, 1 / 30, 20000, false, undefined, 'sheltered', undefined, undefined, 0, FLAT_ROUTE);
  assert.ok(
    typeof shelteredRider.packEnvMinM === 'number' && typeof shelteredRider.packEnvMaxM === 'number',
    'PackPositioning3D should sync packEnvMinM and packEnvMaxM onto riders',
  );

  shelteredRider.lane3dM = -0.45;
  shelteredRider.dist3dM = 2995.8;
  shelteredRider.packEnvMinM = -1.6;
  shelteredRider.packEnvMaxM = 1.4;

  exposedOutsideRider.lane3dM = 3.05;
  exposedOutsideRider.dist3dM = 2995.8;
  exposedOutsideRider.packEnvMinM = -1.6;
  exposedOutsideRider.packEnvMaxM = 1.4;

  outsideLeadout.lane3dM = 2.25;
  outsideLeadout.dist3dM = 2997.9;
  outsideLeadout.packEnvMinM = -1.6;
  outsideLeadout.packEnvMaxM = 1.4;

  outsideFollower.lane3dM = 2.25;
  outsideFollower.dist3dM = 2996.1;
  outsideFollower.packEnvMinM = -1.6;
  outsideFollower.packEnvMaxM = 1.4;

  // Settle draft smoothing over ~1.5s
  for (let step = 0; step < 30; step++) {
    computeRealistic3DDraft(allRiders, { dtSeconds: 0.05 });
  }

  assert.ok(
    shelteredRider.draftBenefit >= 0.45,
    `Expected deep-pack sheltered rider draft >= 0.45, got ${shelteredRider.draftBenefit.toFixed(3)}`,
  );
  assert.equal(shelteredRider.isInOutsideWind, false, 'Sheltered pack rider must not be flagged isInOutsideWind');

  assert.ok(
    exposedOutsideRider.draftBenefit <= cfg.outsideWindDraftFloorCap + 0.01,
    `Expected exposed outside-lane rider draft <= ${cfg.outsideWindDraftFloorCap}, got ${exposedOutsideRider.draftBenefit.toFixed(3)}`,
  );
  assert.equal(exposedOutsideRider.isInOutsideWind, true, 'Exposed outside-lane rider should be flagged isInOutsideWind');

  assert.ok(
    outsideFollower.draftBenefit >= 0.30,
    `Expected rider tucked directly behind leadout wheel in outside lane to retain slipstream >= 0.30, got ${outsideFollower.draftBenefit.toFixed(3)}`,
  );
  assert.equal(
    outsideFollower.isInOutsideWind,
    false,
    'Rider tucked directly behind a leadout wheel in outside lane must not be flagged isInOutsideWind',
  );
});
