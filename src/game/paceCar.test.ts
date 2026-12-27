/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PACE_CAR_BUMPER_GAP_METERS,
  PACE_CAR_END_WATTS,
  PACE_CAR_MASS_KG,
  PACE_CAR_MAX_ZONE_METERS,
  PACE_CAR_START_WATTS,
  calculatePaceCarPowerWatts,
  createNeutralPaceCar,
  enforceNeutralPaceCarCeiling,
  getNeutralZoneDistanceMeters,
  stepNeutralPaceCar,
} from './paceCar.ts';
import { CourseRoute, RiderState } from './types.ts';
import { createConfiguredPeloton } from './roster.ts';
import { partitionPelotonGroups } from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';

function makeTestRoute(totalDistanceKm: number, avgGradient: number = 0): CourseRoute {
  return {
    id: `test-route-${totalDistanceKm}-${avgGradient}`,
    name: 'Test Route',
    description: 'Unit test route',
    totalDistanceKm,
    totalAscentMeters: Math.max(0, Math.round(totalDistanceKm * 1000 * Math.max(0, avgGradient))),
    maxGradient: Math.abs(avgGradient),
    sectors: [
      {
        id: 's1',
        name: 'Start Sector',
        startKm: 0,
        endKm: totalDistanceKm,
        description: 'Flat or steady gradient test sector',
        avgGradient,
        maxGradient: Math.abs(avgGradient),
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
  };
}

test('getNeutralZoneDistanceMeters computes 5% of course distance capped at 2.5km', () => {
  assert.equal(getNeutralZoneDistanceMeters(10), 500);
  assert.equal(getNeutralZoneDistanceMeters(35.55), 1777.5);
  assert.equal(getNeutralZoneDistanceMeters(48.5), 2425);
  assert.equal(getNeutralZoneDistanceMeters(50), PACE_CAR_MAX_ZONE_METERS);
  assert.equal(getNeutralZoneDistanceMeters(100), PACE_CAR_MAX_ZONE_METERS);
  assert.equal(getNeutralZoneDistanceMeters(220), PACE_CAR_MAX_ZONE_METERS);
  assert.equal(getNeutralZoneDistanceMeters(0), 0);
});

test('calculatePaceCarPowerWatts opens gently for warmup then eases up from 200W to 300W across neutral zone', () => {
  assert.equal(PACE_CAR_START_WATTS, 200);
  assert.equal(PACE_CAR_END_WATTS, 300);
  const startW = calculatePaceCarPowerWatts(0, 2500);
  const w300 = calculatePaceCarPowerWatts(300, 2500);
  const w600 = calculatePaceCarPowerWatts(600, 2500);
  const midW = calculatePaceCarPowerWatts(1250, 2500);
  assert.ok(startW >= 140 && startW < 155, `Expected gentle warmup launch near 144W, got ${startW}`);
  assert.ok(w300 > startW && w300 < 185, `Expected easy early rollout at 300m, got ${w300}`);
  assert.ok(w600 > 200 && w600 < 215, `Expected ramp settled into 200W+ band by 600m, got ${w600}`);
  assert.equal(midW, 225);
  assert.equal(calculatePaceCarPowerWatts(2500, 2500), PACE_CAR_END_WATTS);
  assert.equal(calculatePaceCarPowerWatts(3000, 2500), PACE_CAR_END_WATTS);
  // Short 20km course -> 1000m neutral zone: midpoint 500m is past 350m scaled warmup
  assert.equal(calculatePaceCarPowerWatts(500, 1000), 225);
});

test('createNeutralPaceCar spawns 65kg pace car ahead of the peloton and skips if already past KM 0', () => {
  const peloton = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 12,
    makeup: 'rivals',
    division: 'mens',
  });
  const maxRiderDist = Math.max(...peloton.map((r) => r.distance));

  const freshCar = createNeutralPaceCar(peloton, 100);
  assert.equal(freshCar.active, true);
  assert.equal(freshCar.visible, true);
  assert.equal(freshCar.massKg, PACE_CAR_MASS_KG);
  assert.equal(freshCar.neutralEndMeters, 2500);
  assert.ok(freshCar.distance > maxRiderDist, 'Pace car starts ahead of front rider');
  assert.ok(freshCar.powerWatts > 140 && freshCar.powerWatts < PACE_CAR_START_WATTS);

  // Resumed stage past KM 0
  const advancedRiders = peloton.map((r) => ({ ...r, distance: r.distance + 4000 }));
  const resumedCar = createNeutralPaceCar(advancedRiders, 100);
  assert.equal(resumedCar.active, false);
  assert.equal(resumedCar.visible, false);
});

test('stepNeutralPaceCar obeys 65kg grade physics, transitions at KM 0, and exits cleanly', () => {
  const flatRoute = makeTestRoute(100, 0);
  const uphillRoute = makeTestRoute(100, 0.08);

  const flatCar = createNeutralPaceCar([{ distance: 0, speed: 8.5 }], 100);
  const climbCar = createNeutralPaceCar([{ distance: 0, speed: 8.5 }], 100);

  for (let i = 0; i < 120; i++) {
    stepNeutralPaceCar(flatCar, 0.1, flatRoute);
    stepNeutralPaceCar(climbCar, 0.1, uphillRoute);
  }
  assert.ok(
    flatCar.speed > climbCar.speed + 2.5,
    `65kg pace car should be significantly faster on flat (${flatCar.speed.toFixed(2)}) than 8% climb (${climbCar.speed.toFixed(2)})`
  );

  // Run short course (10km -> 500m neutral zone) to KM 0 flag drop
  const shortRoute = makeTestRoute(10, 0);
  const shortCar = createNeutralPaceCar([{ distance: 10, speed: 8.5 }], 10);
  let crossedCount = 0;
  let powerNearEnd = 0;
  for (let step = 0; step < 1200; step++) {
    if (shortCar.active) powerNearEnd = shortCar.powerWatts;
    const res = stepNeutralPaceCar(shortCar, 0.1, shortRoute);
    if (res.crossedKmZero) crossedCount++;
  }
  assert.equal(crossedCount, 1, 'KM 0 flag drop fires once');
  assert.ok(powerNearEnd >= 290, `Power ramped close to 300W before KM 0 (was ${powerNearEnd})`);
  assert.equal(shortCar.active, false);
  assert.equal(shortCar.visible, false, 'Pace car fades out after 3s post-KM 0 exit');
  assert.ok(shortCar.laneM <= -2.0, 'Pace car pulls off onto shoulder during exit');
});

test('enforceNeutralPaceCarCeiling keeps riders behind bumper while active and releases after KM 0', () => {
  const riders = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 6,
    makeup: 'rivals',
    division: 'mens',
  });
  const car = createNeutralPaceCar(riders, 100);
  car.distance = 300;
  car.speed = 10.5;

  // Simulate a fast surging rider trying to overtake the car
  riders[0].distance = 302;
  riders[0].speed = 16.0;
  enforceNeutralPaceCarCeiling(riders, car);

  assert.equal(riders[0].distance, 300 - PACE_CAR_BUMPER_GAP_METERS);
  assert.equal(riders[0].speed, 10.5);

  // Once KM 0 passes (active = false), riders may overtake freely
  car.active = false;
  riders[0].distance = 305;
  riders[0].speed = 16.0;
  enforceNeutralPaceCarCeiling(riders, car);
  assert.equal(riders[0].distance, 305);
  assert.equal(riders[0].speed, 16.0);
});

test('updateAiRiderDecisions suppresses attacks and paces behind active pace car', () => {
  const riders: RiderState[] = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 10,
    makeup: 'rivals',
    division: 'mens',
  });
  riders[1].stageJob = 'breakaway';
  riders[1].wPrimeBal = riders[1].wPrimeMax;
  riders[1].harmony = 10; // Even stressed harmony shouldn't attack behind the pace car

  const groups = partitionPelotonGroups(riders, []);
  const car = createNeutralPaceCar(riders, 100);

  for (let i = 0; i < riders.length; i++) {
    const decision = updateAiRiderDecisions(riders[i], riders, groups, 0.1, undefined, undefined, car);
    assert.notEqual(decision.role, 'attack', 'No attacks allowed during neutralized start');
    assert.notEqual(decision.role, 'bridge', 'No bridges allowed during neutralized start');
    assert.notEqual(decision.role, 'follow-attack', 'No follow-attacks allowed during neutralized start');
    assert.equal(decision.role, 'draft');
    assert.ok(
      decision.targetPower <= Math.round(riders[i].criticalPower * 1.05),
      `Neutralized power (${decision.targetPower}W) stays controlled vs CP (${riders[i].criticalPower}W)`
    );
  }
});

test('createNeutralPaceCar with standingStart stages at 0 km/h and 0W then accelerates smoothly on GO', () => {
  const flatRoute = makeTestRoute(100, 0);
  const car = createNeutralPaceCar([{ distance: 10, speed: 0 }], 100, { standingStart: true });
  assert.equal(car.active, true);
  assert.equal(car.visible, true);
  assert.equal(car.speed, 0);
  assert.equal(car.powerWatts, 0);

  // First tick on GO ramps smoothly upward from 0 m/s with gentle warmup launch power
  stepNeutralPaceCar(car, 1 / 60, flatRoute);
  assert.ok(car.powerWatts > 140 && car.powerWatts < PACE_CAR_START_WATTS);
  assert.ok(car.speed > 0 && car.speed < 0.5, `Expected smooth launch from 0 m/s, got ${car.speed}`);

  // After 3 seconds of gentle warmup driving at 65kg, pace car accelerates smoothly without surging ahead
  for (let i = 0; i < 180; i++) {
    stepNeutralPaceCar(car, 1 / 60, flatRoute);
  }
  assert.ok(car.speed > 3.0 && car.speed < 5.0, `Pace car should reach gentle warmup rollout speed after 3s (got ${car.speed.toFixed(2)} m/s)`);
});

test('stepNeutralPaceCar brakes smoothly into tight corners when course spline is provided', () => {
  const flatRoute = makeTestRoute(100, 0);
  const straightCar = createNeutralPaceCar([{ distance: 1000, speed: 12.0 }], 100);
  const cornerCar = createNeutralPaceCar([{ distance: 1000, speed: 12.0 }], 100);
  straightCar.speed = 12.0;
  cornerCar.speed = 12.0;

  const tightBendSpline = {
    sampleRacingLineData(distM: number, out: { roadCurvature: number; idealCurvature: number; idealOffset: number }) {
      // Hairpin-like bend (~10m radius) between 1015m and 1045m
      const kappa = distM >= 1015 && distM <= 1045 ? 0.1 : 0;
      out.roadCurvature = kappa;
      out.idealCurvature = kappa * 0.7;
      out.idealOffset = 0;
      return out;
    },
  };

  for (let i = 0; i < 40; i++) {
    stepNeutralPaceCar(straightCar, 0.1, flatRoute);
    stepNeutralPaceCar(cornerCar, 0.1, flatRoute, { spline: tightBendSpline, isWetRoad: false });
  }

  assert.ok(
    cornerCar.speed < straightCar.speed - 2.0,
    `Pace car must brake cleanly into tight bend (corner=${cornerCar.speed.toFixed(2)} m/s vs straight=${straightCar.speed.toFixed(2)} m/s)`
  );
  assert.ok(
    cornerCar.speed < 9.0,
    `Pace car speed entering 10m-radius corner should drop safely (got ${cornerCar.speed.toFixed(2)} m/s)`
  );
});
