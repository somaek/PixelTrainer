/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRacingLineLUT,
  buildRacingLineLUTFromArrays,
  createGuidanceScratch,
  sampleRacingLineGuidance,
  type RawCoursePoint,
} from './racingLineSolver.ts';
import type { CourseRoute, GpxTrackPoint, RiderState } from '../game/types.ts';
import { stepPhysics } from '../game/physics.ts';
import { CourseSpline3D, createRoadFrame3D } from '../game/render3d/courseSpline3d.ts';
import { PackPositioning3D } from '../game/render3d/packPositioning3d.ts';
import { CorneringPhysicsSolver } from '../game/corneringPhysics.ts';
import { PelotonRenderer3D } from '../game/render3d/pelotonRenderer3d.ts';

function generatePolyline(params: {
  segments: Array<
    | { type: 'straight'; lengthM: number; grade?: number; halfWidth?: number }
    | {
        type: 'arc';
        radiusM: number;
        angleRad: number;
        dir: 1 | -1; // +1 right, -1 left
        grade?: number;
        halfWidth?: number;
      }
  >;
  stepM?: number;
}): RawCoursePoint[] {
  const stepM = params.stepM ?? 2.0;
  const pts: RawCoursePoint[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  // Heading 0 = facing North (-Z) so right vector = (+1, 0) (+X)
  // Increasing heading turns clockwise toward +X (Right turn, kappa > 0)
  let heading = 0;

  const push = (hw: number) => {
    pts.push({ x, y, z, halfWidthL: hw, halfWidthR: hw });
  };
  push(params.segments[0]?.halfWidth ?? 3.5);

  for (const seg of params.segments) {
    const grade = seg.grade ?? 0;
    const hw = seg.halfWidth ?? 3.5;
    if (seg.type === 'straight') {
      const steps = Math.max(1, Math.round(seg.lengthM / stepM));
      const ds = seg.lengthM / steps;
      for (let i = 0; i < steps; i++) {
        x += Math.sin(heading) * ds;
        z -= Math.cos(heading) * ds;
        y += grade * ds;
        push(hw);
      }
    } else {
      const arcLen = seg.radiusM * seg.angleRad;
      const steps = Math.max(8, Math.round(arcLen / stepM));
      const ds = arcLen / steps;
      const dH = (seg.dir * seg.angleRad) / steps;
      for (let i = 0; i < steps; i++) {
        heading += dH * 0.5;
        x += Math.sin(heading) * ds;
        z -= Math.cos(heading) * ds;
        y += grade * ds;
        heading += dH * 0.5;
        push(hw);
      }
    }
  }
  return pts;
}

test('Coordinate convention, two-line separation (dShort vs dFast), and peak curvature reduction on 90° right & left bends', () => {
  const rightPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 120 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI / 2, dir: 1 },
      { type: 'straight', lengthM: 120 },
    ],
  });
  const lut = buildRacingLineLUT(rightPts, { ds: 2.0, edgeMargin: 0.55 });

  let peakCurv = 0;
  let apexIdx = 0;
  let peakKappaFast = 0;
  for (let i = 0; i < lut.sampleCount; i++) {
    if (lut.curvature[i] > peakCurv) {
      peakCurv = lut.curvature[i];
      apexIdx = i;
    }
    if (Math.abs(lut.kappaFast[i]) > peakKappaFast) {
      peakKappaFast = Math.abs(lut.kappaFast[i]);
    }
  }

  // Right turn must have positive curvature (+kappa) and right vector pointing +X at start
  assert.ok(lut.rightX[0] > 0.99 && Math.abs(lut.rightZ[0]) < 0.05);
  assert.ok(peakCurv > 0.025, `Right turn must have positive curvature (got ${peakCurv.toFixed(4)})`);

  // dFast swings outside (-offset) on entry, inside (+offset) at apex, outside (-offset) on exit
  const entryIdx = Math.max(0, apexIdx - Math.round(32 / lut.ds));
  const exitIdx = Math.min(lut.sampleCount - 1, apexIdx + Math.round(32 / lut.ds));
  assert.ok(
    lut.dFast[entryIdx] < -0.25,
    `dFast entry should swing outside (-d) before right turn (got ${lut.dFast[entryIdx].toFixed(3)}m)`
  );
  assert.ok(
    lut.dFast[apexIdx] > 1.5,
    `dFast apex should hug inside (+d) of right turn (got ${lut.dFast[apexIdx].toFixed(3)}m)`
  );
  assert.ok(
    lut.dFast[exitIdx] < -0.25,
    `dFast exit should sweep back outside (-d) after right turn (got ${lut.dFast[exitIdx].toFixed(3)}m)`
  );

  // dShort hugs inside (+offset) without swinging outside on entry
  assert.ok(
    lut.dShort[apexIdx] > 1.5,
    `dShort should hug inside apex (got ${lut.dShort[apexIdx].toFixed(3)}m)`
  );
  assert.ok(
    lut.dShort[entryIdx] > lut.dFast[entryIdx] + 0.25,
    `dShort must not swing wide outside like dFast (dShort=${lut.dShort[entryIdx].toFixed(3)}, dFast=${lut.dFast[entryIdx].toFixed(3)})`
  );

  // Minimum-curvature line strictly reduces peak curvature
  assert.ok(
    peakKappaFast < peakCurv * 0.90,
    `kappaFast peak (${peakKappaFast.toFixed(4)}) must be lower than centerline (${peakCurv.toFixed(4)})`
  );

  // Left turn produces negative curvature and mirrored inside (-d) apex
  const leftPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 120 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI / 2, dir: -1 },
      { type: 'straight', lengthM: 120 },
    ],
  });
  const leftLut = buildRacingLineLUT(leftPts, { ds: 2.0, edgeMargin: 0.55 });
  let minCurv = 0;
  let leftApexIdx = 0;
  for (let i = 0; i < leftLut.sampleCount; i++) {
    if (leftLut.curvature[i] < minCurv) {
      minCurv = leftLut.curvature[i];
      leftApexIdx = i;
    }
  }
  assert.ok(minCurv < -0.025, `Left turn must have negative curvature (got ${minCurv.toFixed(4)})`);
  assert.ok(leftLut.dFast[leftApexIdx] < -1.5, `Left turn apex must hug inside (-d)`);
});

test('S-curve linkage eliminates overshoot and reports isSCurveLinked in guidance', () => {
  const sPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 100 },
      { type: 'arc', radiusM: 30, angleRad: Math.PI * 0.42, dir: 1 },
      { type: 'straight', lengthM: 14 },
      { type: 'arc', radiusM: 30, angleRad: Math.PI * 0.42, dir: -1 },
      { type: 'straight', lengthM: 100 },
    ],
  });
  const lut = buildRacingLineLUT(sPts, { ds: 2.0, edgeMargin: 0.55 });

  // Locate peak of Turn 1 (+right) and Turn 2 (-left)
  let apex1 = 0;
  let apex2 = 0;
  let maxK = 0;
  let minK = 0;
  for (let i = 0; i < lut.sampleCount; i++) {
    if (lut.curvature[i] > maxK) {
      maxK = lut.curvature[i];
      apex1 = i;
    }
    if (lut.curvature[i] < minK) {
      minK = lut.curvature[i];
      apex2 = i;
    }
  }
  assert.ok(apex2 > apex1, 'Turn 2 must follow Turn 1');
  assert.ok(lut.dFast[apex1] > 1.2, 'S-curve must clip right apex');
  assert.ok(lut.dFast[apex2] < -1.2, 'S-curve must clip left apex');

  // Between apex1 and apex2, dFast should transition monotonically from +d to -d without overshooting outside
  let reversals = 0;
  for (let i = apex1 + 1; i < apex2; i++) {
    const step = lut.dFast[i] - lut.dFast[i - 1];
    if (step > 0.08) reversals++;
  }
  assert.equal(reversals, 0, `S-curve transition between apexes must not overshoot/reverse (got ${reversals})`);

  // Guidance approaching Turn 1 at race speed detects opposite-sign linked S-curve
  const scratch = createGuidanceScratch();
  const ret = sampleRacingLineGuidance(lut, (apex1 - 8) * lut.ds, 14.0, 1.0, scratch);
  assert.strictEqual(ret, scratch, 'sampleRacingLineGuidance must mutate and return caller scratch object');
  assert.equal(scratch.isSCurveLinked, true, 'Guidance must flag linked S-curve inside L_link horizon');
  assert.ok(scratch.blendLambda > 0.45, `High-speed S-curve should blend toward dFast (lambda=${scratch.blendLambda.toFixed(2)})`);
});

test('Speed-dependent blendLambda (climbing dShort vs descending dFast), steep-hairpin relief, and downhill late-apex shift', () => {
  // 1. Climbing >10% steep hairpin gets 40% inner-curb relief on dShort and low blendLambda at 4.5 m/s
  const steepClimbPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 80, grade: 0.13 },
      { type: 'arc', radiusM: 16, angleRad: Math.PI * 0.9, dir: 1, grade: 0.13 },
      { type: 'straight', lengthM: 80, grade: 0.13 },
    ],
  });
  const climbLut = buildRacingLineLUT(steepClimbPts, { ds: 2.0, edgeMargin: 0.55 });
  let climbApexIdx = 0;
  let climbPeakK = 0;
  for (let i = 0; i < climbLut.sampleCount; i++) {
    if (climbLut.curvature[i] > climbPeakK) {
      climbPeakK = climbLut.curvature[i];
      climbApexIdx = i;
    }
  }
  const fullInsideMax = 3.5 - 0.55; // 2.95 m
  assert.ok(
    climbLut.dShort[climbApexIdx] <= fullInsideMax * 0.62 + 0.05,
    `Steep >10% hairpin dShort must apply 40% inner-curb relief (got ${climbLut.dShort[climbApexIdx].toFixed(3)}m vs max ${(fullInsideMax * 0.6).toFixed(3)}m)`
  );

  const gClimb = createGuidanceScratch();
  sampleRacingLineGuidance(climbLut, climbApexIdx * climbLut.ds - 14, 4.0, 1.0, gClimb);
  assert.ok(
    gClimb.blendLambda < 0.05,
    `Slow climbing speed (4 m/s) must select pure shortest-path dShort (lambda=${gClimb.blendLambda.toFixed(3)})`
  );

  // 2. Downhill bend shifts dFast apex later than flat bend and switches blendLambda toward 1.0 at 17 m/s
  const flatPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 100, grade: 0 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI / 2, dir: 1, grade: 0 },
      { type: 'straight', lengthM: 100, grade: 0 },
    ],
  });
  const downhillPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 100, grade: -0.09 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI / 2, dir: 1, grade: -0.09 },
      { type: 'straight', lengthM: 100, grade: -0.09 },
    ],
  });
  const flatLut = buildRacingLineLUT(flatPts, { ds: 2.0, edgeMargin: 0.55 });
  const downLut = buildRacingLineLUT(downhillPts, { ds: 2.0, edgeMargin: 0.55 });

  const findWeightedApexS = (lut: ReturnType<typeof buildRacingLineLUT>) => {
    let wSum = 0;
    let wsSum = 0;
    for (let i = 0; i < lut.sampleCount; i++) {
      if (lut.dFast[i] > 1.5) {
        const w = lut.dFast[i] - 1.5;
        wSum += w;
        wsSum += w * i * lut.ds;
      }
    }
    return wsSum / Math.max(1e-6, wSum);
  };
  const flatApexS = findWeightedApexS(flatLut);
  const downApexS = findWeightedApexS(downLut);
  assert.ok(
    downApexS > flatApexS + 1.2,
    `Downhill dFast must shift apex later (downApexS=${downApexS.toFixed(2)}m vs flatApexS=${flatApexS.toFixed(2)}m)`
  );

  const gFast = createGuidanceScratch();
  sampleRacingLineGuidance(downLut, flatApexS - 30, 20.0, 1.0, gFast);
  assert.ok(
    gFast.blendLambda > 0.95,
    `Fast descending speed (20 m/s) must select minimum-curvature dFast (lambda=${gFast.blendLambda.toFixed(3)})`
  );
  assert.ok(
    gFast.maxCornerSpeed < 19.0,
    `Approaching downhill bend at 20 m/s must report feathered braking target (got ${gFast.maxCornerSpeed.toFixed(2)} m/s)`
  );
});

test('Backward feathered braking envelope tapers smoothly into hairpin and accounts for grade & wetness', () => {
  const dryPts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 140, grade: -0.07 },
      { type: 'arc', radiusM: 15, angleRad: Math.PI * 0.85, dir: 1, grade: -0.07 },
      { type: 'straight', lengthM: 120, grade: -0.07 },
    ],
  });
  const dryLut = buildRacingLineLUT(dryPts, { ds: 2.0, wetness: 0.0 });
  const wetLut = buildRacingLineLUT(dryPts, { ds: 2.0, wetness: 0.85 });

  let apexIdx = 0;
  let minDrySpeed = Infinity;
  for (let i = 0; i < dryLut.sampleCount; i++) {
    if (dryLut.maxSpeedFast[i] < minDrySpeed) {
      minDrySpeed = dryLut.maxSpeedFast[i];
      apexIdx = i;
    }
  }
  // Approach speeds should decrease smoothly toward apex (no abrupt cliffs)
  for (let i = Math.max(1, apexIdx - 25); i < apexIdx; i++) {
    assert.ok(
      dryLut.maxSpeedFast[i] <= dryLut.maxSpeedFast[i - 1] + 0.05,
      `Braking envelope must be smooth/non-increasing into apex at idx ${i}`
    );
  }
  assert.ok(
    wetLut.maxSpeedFast[apexIdx] < dryLut.maxSpeedFast[apexIdx] - 1.5,
    `Wet road must produce strictly lower apex speed (wet=${wetLut.maxSpeedFast[apexIdx].toFixed(2)} vs dry=${dryLut.maxSpeedFast[apexIdx].toFixed(2)})`
  );
});

test('Synchronous build performance stays fast on long stages via typed-array adapter', () => {
  // Construct a realistic 180 km Grand Tour stage with 45 technical bends/hairpins
  const stepM = 3.0;
  const n180 = Math.floor(180000 / stepM) + 1; // 60,001 samples @ 3m (CourseSpline3D default)
  const posX = new Float64Array(n180);
  const posY = new Float64Array(n180);
  const posZ = new Float64Array(n180);
  const hwL = new Float32Array(n180);
  const hwR = new Float32Array(n180);
  hwL.fill(3.75);
  hwR.fill(3.75);

  let x = 0;
  let y = 0;
  let z = 0;
  let heading = 0;
  for (let i = 1; i < n180; i++) {
    const mod = i % 1333;
    let kappa = 0;
    if (mod >= 400 && mod < 420) {
      kappa = (Math.floor(i / 1333) % 2 === 0 ? 1 : -1) * 0.035;
    }
    heading += kappa * stepM;
    x += Math.sin(heading) * stepM;
    z -= Math.cos(heading) * stepM;
    y += Math.sin(i * 0.0005) * 0.04 * stepM;
    posX[i] = x;
    posY[i] = y;
    posZ[i] = z;
  }

  // Warm up V8 JIT on both resample and direct-step paths (10 km slice)
  const nWarm = Math.floor(10000 / stepM) + 1;
  buildRacingLineLUTFromArrays(
    posX.subarray(0, nWarm),
    posY.subarray(0, nWarm),
    posZ.subarray(0, nWarm),
    hwL.subarray(0, nWarm),
    hwR.subarray(0, nWarm),
    stepM,
    { ds: 2.0, edgeMargin: 0.60 }
  );
  buildRacingLineLUTFromArrays(
    posX.subarray(0, nWarm),
    posY.subarray(0, nWarm),
    posZ.subarray(0, nWarm),
    hwL.subarray(0, nWarm),
    hwR.subarray(0, nWarm),
    stepM,
    { ds: stepM, edgeMargin: 0.60 }
  );

  // Measure 50 km stage @ 2.0m resolution
  const n50 = Math.floor(50000 / stepM) + 1;
  const t50 = performance.now();
  const lut50 = buildRacingLineLUTFromArrays(
    posX.subarray(0, n50),
    posY.subarray(0, n50),
    posZ.subarray(0, n50),
    hwL.subarray(0, n50),
    hwR.subarray(0, n50),
    stepM,
    { ds: 2.0, edgeMargin: 0.60 }
  );
  const elapsed50Ms = performance.now() - t50;
  assert.ok(lut50.sampleCount > 24000);
  assert.ok(
    elapsed50Ms < 350.0,
    `50 km @ 2m synchronous precompute must stay fast (took ${elapsed50Ms.toFixed(2)} ms)`
  );

  // Measure full 180 km stage @ 3.0m resolution
  const t180 = performance.now();
  const lut180 = buildRacingLineLUTFromArrays(posX, posY, posZ, hwL, hwR, stepM, {
    ds: stepM,
    edgeMargin: 0.60,
  });
  const elapsed180Ms = performance.now() - t180;
  assert.equal(lut180.sampleCount, n180);
  assert.ok(
    elapsed180Ms < 400.0,
    `180 km synchronous precompute must stay fast (took ${elapsed180Ms.toFixed(2)} ms)`
  );

  // Hot-loop sanity: 176 riders x 60 ticks = 10,560 queries must run without allocations or stalls
  const scratch = createGuidanceScratch();
  const q0 = performance.now();
  let acc = 0;
  for (let tick = 0; tick < 60; tick++) {
    for (let r = 0; r < 176; r++) {
      sampleRacingLineGuidance(lut180, 1000 + r * 3.5 + tick * 0.5, 13.5, 1.0, scratch);
      acc += scratch.targetOffset + scratch.maxCornerSpeed;
    }
  }
  const queryMs = performance.now() - q0;
  assert.ok(Number.isFinite(acc));
  assert.ok(queryMs < 80.0, `176-rider 60-tick guidance queries must be fast (took ${queryMs.toFixed(2)} ms)`);
});

function buildCourseRouteForIntegration(params: {
  id: string;
  segments: Array<
    | { type: 'straight'; lengthM: number }
    | { type: 'arc'; radiusM: number; angleRad: number; dir: 1 | -1 }
  >;
  grade: number;
}): CourseRoute {
  const metersPerDegLat = 111195;
  const lat0 = 45.0;
  const lon0 = 6.0;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const pts: GpxTrackPoint[] = [];
  let x = 0;
  let z = 0;
  let dist = 0;
  let heading = 0;
  const step = 3.0;

  const pushPt = () => {
    pts.push({
      lat: lat0 + z / metersPerDegLat,
      lon: lon0 + x / (metersPerDegLat * cosLat),
      ele: 1200 + dist * params.grade,
      cumulativeDistanceMeters: dist,
    });
  };
  pushPt();

  for (const seg of params.segments) {
    if (seg.type === 'straight') {
      const steps = Math.max(1, Math.round(seg.lengthM / step));
      const ds = seg.lengthM / steps;
      for (let i = 0; i < steps; i++) {
        x += Math.sin(heading) * ds;
        z += Math.cos(heading) * ds;
        dist += ds;
        pushPt();
      }
    } else {
      const arcLen = seg.radiusM * seg.angleRad;
      const steps = Math.max(8, Math.round(arcLen / step));
      const ds = arcLen / steps;
      const dH = (seg.dir * seg.angleRad) / steps;
      for (let i = 0; i < steps; i++) {
        heading += dH * 0.5;
        x += Math.sin(heading) * ds;
        z += Math.cos(heading) * ds;
        heading += dH * 0.5;
        dist += ds;
        pushPt();
      }
    }
  }

  return {
    id: params.id,
    name: params.id,
    description: 'Integration test course',
    theme: 'alpine',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: params.grade > 0 ? dist * params.grade : 0,
    maxGradient: Math.abs(params.grade),
    sectors: [
      {
        id: 'sec-1',
        name: 'Alpine Section',
        startKm: 0,
        endKm: dist / 1000,
        description: '',
        avgGradient: params.grade,
        maxGradient: params.grade,
        roadType: 'tarmac',
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: pts,
  };
}

function makeIntegrationRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    bib: 21,
    archetype: 'all-rounder',
    jerseyColor: '#2563eb',
    accentColor: '#f8fafc',
    helmetColor: '#1e293b',
    skinTone: '#e8be9e',
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Alpine Pro',
    isPlayer: overrides.isPlayer ?? false,
    phenotype: overrides.phenotype ?? 'all-rounder',
    weightKg: 68,
    heightCm: 179,
    bikeWeightKg: 6.8,
    cdaBase: 0.29,
    criticalPower: 400,
    wPrimeMax: 22000,
    maxSprintPower: 1100,
    glycogenMultiplier: 1.0,
    distance: overrides.distance ?? 80,
    speed: overrides.speed ?? 19.5,
    power: overrides.power ?? 120,
    targetPower: overrides.targetPower ?? 120,
    cadence: overrides.cadence ?? 90,
    heartRate: 155,
    wPrimeBal: 22000,
    glycogenPercent: 95,
    isBonked: false,
    bonkTimer: 0,
    posture: overrides.posture ?? 'drops',
    draftBenefit: 0,
    currentGradient: overrides.currentGradient ?? 0,
    targetRole: overrides.targetRole ?? 'pull',
    pullTimer: 0,
    fatigueIndex: 0,
    gelsRemaining: 2,
    controlMode: 'tactical',
    aiIntent: 'cruising',
    aiIntentTimer: 0,
    aiTargetGapMeters: 0,
    raceStatus: 'racing',
    finishTimeSeconds: null,
    finishedDistance: 0,
    sprintPoints: 0,
    komPoints: 0,
    groupId: 1,
    rank: 1,
    gapToLeaderSeconds: 0,
    isDrafting: false,
    isAttacking: false,
    isSprinting: false,
    isSurging: false,
    isAccelerating: false,
    isOvertaking: false,
    isReelingIn: false,
    isClosingGap: false,
    isBridging: false,
    isProtectingLeader: false,
    isDropProtection: false,
    isBlocking: false,
    isNeutralized: false,
    isOutOfSaddle: false,
    isCoastDescending: false,
    isInAeroTuck: false,
    isDrinking: false,
    isEating: false,
    isLookingBack: false,
    isRadioCall: false,
    isPointingHazard: false,
    isWipingSweat: false,
    isPullingThrough: false,
    isEasingBack: false,
    isSittingUp: false,
    isCelebrating: false,
    isExhausted: false,
    isPacing: false,
    isGrinding: false,
    isStanding: false,
    isRecovering: false,
    isPushing: false,
    isHoldingWheel: false,
    isChasing: false,
    isLeadingGroup: false,
    isInBreakaway: false,
    isDropped: false,
    isStruggling: false,
    isCramping: false,
    isMechanical: false,
    isPuncture: false,
    isCrash: false,
    isFinished: false,
    isDNF: false,
    isDNS: false,
    isTimeCut: false,
    isLeader: false,
    isGCLeader: false,
    isPointsLeader: false,
    isKOMLeader: false,
    isYouthLeader: false,
    isStageWinner: false,
    isActive: true,
    pacelinePhase: overrides.pacelinePhase ?? 'pulling',
    pedalAngle: 0,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM ?? overrides.distance ?? 80,
    ...overrides,
  } as RiderState;
}

test('Step 3 Integration: Alpine S-curve descent (~70 km/h) swings wide, links Turn 1 -> Turn 2 without overshoot, feathers braking, narrows pack, and leans smoothly', () => {
  const alpineCourse = buildCourseRouteForIntegration({
    id: 'alpine-scurve-descent',
    segments: [
      { type: 'straight', lengthM: 180 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI * 0.42, dir: 1 }, // Right turn (~42m)
      { type: 'straight', lengthM: 14 },
      { type: 'arc', radiusM: 32, angleRad: Math.PI * 0.42, dir: -1 }, // Linked Left turn (~42m)
      { type: 'straight', lengthM: 180 },
    ],
    grade: -0.07,
  });

  const spline = new CourseSpline3D(alpineCourse, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
    wetness: 0.0,
  });

  const lut = spline.getRacingLineLUT();
  assert.ok(lut && lut.sampleCount > 100, 'CourseSpline3D must expose synchronously precomputed RacingLineLUT');

  // Locate Turn 1 (+right) and Turn 2 (-left) curvature peaks
  let apex1Dist = 0;
  let apex2Dist = 0;
  let maxK = 0;
  let minK = 0;
  for (let d = 0; d <= spline.totalDistanceM; d += 2.0) {
    const k = spline.sampleRoadCurvature(d);
    if (k > maxK) {
      maxK = k;
      apex1Dist = d;
    }
    if (k < minK) {
      minK = k;
      apex2Dist = d;
    }
  }
  assert.ok(apex2Dist > apex1Dist + 30, 'Turn 2 apex must follow Turn 1 apex');

  // Verify wetness sync lowers maxCornerSpeed synchronously and zero-alloc scratch reuse
  const gDry = createGuidanceScratch();
  const retRef = spline.sampleRacingLineGuidance(apex1Dist - 22, 19.5, 1.0, gDry);
  assert.strictEqual(retRef, gDry, 'CourseSpline3D.sampleRacingLineGuidance must mutate caller scratch');
  const dryLimit = gDry.maxCornerSpeed;
  assert.equal(gDry.isSCurveLinked, true, 'Alpine S-curve approach must flag isSCurveLinked');
  assert.ok(gDry.blendLambda > 0.90, `High-speed descent must select dFast (lambda=${gDry.blendLambda.toFixed(2)})`);

  spline.setRacingLineWetness(0.85);
  const gWet = createGuidanceScratch();
  spline.sampleRacingLineGuidance(apex1Dist - 22, 19.5, 1.0, gWet);
  assert.ok(
    gWet.maxCornerSpeed < dryLimit - 1.5,
    `setRacingLineWetness(0.85) must lower maxCornerSpeed (wet=${gWet.maxCornerSpeed.toFixed(2)} vs dry=${dryLimit.toFixed(2)})`
  );
  spline.setRacingLineWetness(0.0);

  // Simulate solo rider descending at ~70 km/h (19.5 m/s) through the full S-curve
  const pack = new PackPositioning3D();
  const brakeSolver = new CorneringPhysicsSolver();
  const renderer = new PelotonRenderer3D(6);
  const dt = 1 / 30;

  const leader = makeIntegrationRider({
    id: 'alpine-descender',
    distance: apex1Dist - 95,
    speed: 19.5, // 70.2 km/h
    power: 160,
    currentGradient: -0.07,
    lane3dM: 0,
  });

  let preTurn1MinLane = 0;
  let apex1MaxLane = -99;
  let apex2MinLane = 99;
  let wrongSideReversalSteps = 0;
  let prevLinkLane: number | null = null;
  let peakBrakeIntensity = 0;
  let maxSingleTickSpeedDrop = 0;
  let peakRightLeanRad = 0;
  let peakLeftLeanRad = 0;
  let sawRightTuck = false;
  let sawLeftTuck = false;

  for (let f = 0; f < 450 && leader.distance < apex2Dist + 70; f++) {
    brakeSolver.evaluateRiders({
      riders: [leader],
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
    });
    const brakeDecel = brakeSolver.getBrakeDecelAt(0);
    const prevSpeed = leader.speed;
    const phys = stepPhysics({
      speedMps: leader.speed,
      powerWatts: leader.power,
      totalMassKg: 74.8,
      gradient: -0.07,
      cdaBase: leader.cdaBase,
      draftReduction: 0,
      posture: 'drops',
      dtSeconds: dt,
      crr: 0.0045,
      brakeDecelMps2: brakeDecel,
    });
    leader.speed = phys.nextSpeedMps;
    leader.distance += leader.speed * dt;
    leader.pedalAngle = (leader.pedalAngle + (88 / 60) * Math.PI * 2 * dt) % (Math.PI * 2);

    const drop = prevSpeed - leader.speed;
    if (drop > maxSingleTickSpeedDrop) maxSingleTickSpeedDrop = drop;
    if ((leader.brakeIntensity ?? 0) > peakBrakeIntensity) {
      peakBrakeIntensity = leader.brakeIntensity ?? 0;
    }

    pack.update([leader], spline, dt, spline.totalDistanceM);
    renderer.update(
      [leader],
      spline,
      leader.id,
      dt,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      alpineCourse
    );

    const d = leader.dist3dM ?? leader.distance;
    const lane = leader.lane3dM ?? 0;
    if (d >= apex1Dist - 55 && d <= apex1Dist - 12) {
      if (lane < preTurn1MinLane) preTurn1MinLane = lane;
    }
    if (Math.abs(d - apex1Dist) <= 14) {
      if (lane > apex1MaxLane) apex1MaxLane = lane;
    }
    if (Math.abs(d - apex2Dist) <= 14) {
      if (lane < apex2MinLane) apex2MinLane = lane;
    }
    if (d >= apex1Dist + 6 && d <= apex2Dist - 6) {
      if (prevLinkLane !== null && lane - prevLinkLane > 0.12) {
        wrongSideReversalSteps++;
      }
      prevLinkLane = lane;
    }

    const vis = renderer.getRiderVisualState(leader.id)!;
    if (vis.currentLean > peakRightLeanRad) peakRightLeanRad = vis.currentLean;
    if (vis.currentLean < peakLeftLeanRad) peakLeftLeanRad = vis.currentLean;
    if (vis.cornerTuckActive && vis.cornerTurnDir === 1) sawRightTuck = true;
    if (vis.cornerTuckActive && vis.cornerTurnDir === -1) sawLeftTuck = true;
  }

  assert.ok(
    preTurn1MinLane < -0.5,
    `Alpine S-curve descent must swing wide outside before Turn 1 (minLane=${preTurn1MinLane.toFixed(2)}m)`
  );
  assert.ok(
    apex1MaxLane > 1.0,
    `Alpine S-curve descent must clip Turn 1 inside right apex (maxLane=${apex1MaxLane.toFixed(2)}m)`
  );
  assert.ok(
    apex2MinLane < -1.0,
    `Alpine S-curve descent must link directly into Turn 2 inside left apex (minLane=${apex2MinLane.toFixed(2)}m)`
  );
  assert.equal(
    wrongSideReversalSteps,
    0,
    `Rider must not drift back onto wrong side between Turn 1 and Turn 2 (reversals=${wrongSideReversalSteps})`
  );
  assert.ok(
    peakBrakeIntensity > 0.15 && maxSingleTickSpeedDrop < 0.35,
    `Feathered braking must activate smoothly before turn-in without binary speed snap (peakBrake=${peakBrakeIntensity.toFixed(2)}, maxDrop=${maxSingleTickSpeedDrop.toFixed(3)} m/s)`
  );
  assert.ok(
    peakRightLeanRad > 0.25 && peakLeftLeanRad < -0.20,
    `Critically damped roll must lean smoothly right then left through S-curve (right=${(peakRightLeanRad * 180 / Math.PI).toFixed(1)}°, left=${(peakLeftLeanRad * 180 / Math.PI).toFixed(1)}°)`
  );
  assert.ok(
    sawRightTuck && sawLeftTuck,
    `Outside-foot-down posture must engage cleanly for both Turn 1 (+1) and Turn 2 (-1) (rightTuck=${sawRightTuck}, leftTuck=${sawLeftTuck})`
  );

  // Multi-rider pack check: bunch narrows around racing line without collapsing into discrete overlapping lanes
  const packMulti = new PackPositioning3D();
  const group: RiderState[] = [];
  for (let i = 0; i < 6; i++) {
    group.push(
      makeIntegrationRider({
        id: `alpine-pack-${i}`,
        distance: apex1Dist - 85 - Math.floor(i / 2) * 2.4,
        speed: 17.0,
        currentGradient: -0.07,
        lane3dM: i % 2 === 0 ? -1.4 : 1.4,
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        targetRole: i === 0 ? 'pull' : 'draft',
      })
    );
  }
  let minPairLat = Infinity;
  let apexSpan = 0;
  for (let f = 0; f < 300; f++) {
    for (const r of group) r.distance += r.speed * dt;
    packMulti.update(group, spline, dt, spline.totalDistanceM);
    const leadD = group[0].dist3dM ?? group[0].distance;
    let minL = Infinity;
    let maxL = -Infinity;
    for (const r of group) {
      const l = r.lane3dM ?? 0;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    if (Math.abs(leadD - apex1Dist) < 10) {
      apexSpan = Math.max(apexSpan, maxL - minL);
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const dLong = Math.abs((group[i].dist3dM ?? 0) - (group[j].dist3dM ?? 0));
          const dLat = Math.abs((group[i].lane3dM ?? 0) - (group[j].lane3dM ?? 0));
          if (dLong < 1.3 && dLat < minPairLat) minPairLat = dLat;
        }
      }
    }
  }
  assert.ok(
    apexSpan > 0.35 && apexSpan < 5.5,
    `Pack must maintain continuous lateral spread around S-curve apex (apexSpan=${apexSpan.toFixed(2)}m)`
  );
  assert.ok(
    minPairLat >= 0.55,
    `Side-by-side riders in alpine S-curve must retain clean shoulder separation (minPairLat=${minPairLat.toFixed(2)}m)`
  );

  renderer.dispose();
});

test('Step 3 Integration: 12.5% switchback climb (~15 km/h) keeps blendLambda near 0 on dShort with inner-curb relief and continuous pedaling', () => {
  const climbCourse = buildCourseRouteForIntegration({
    id: 'steep-switchback-climb',
    segments: [
      { type: 'straight', lengthM: 140 },
      { type: 'arc', radiusM: 16, angleRad: Math.PI * 0.85, dir: 1 }, // Tight 153° steep hairpin
      { type: 'straight', lengthM: 140 },
    ],
    grade: 0.125, // +12.5% switchback
  });

  const spline = new CourseSpline3D(climbCourse, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
    wetness: 0.0,
  });

  let apexDist = 0;
  let peakK = 0;
  for (let d = 0; d <= spline.totalDistanceM; d += 2.0) {
    const k = spline.sampleRoadCurvature(d);
    if (k > peakK) {
      peakK = k;
      apexDist = d;
    }
  }

  const pack = new PackPositioning3D();
  const renderer = new PelotonRenderer3D(2);
  const dt = 1 / 30;
  const climbSpeedMps = 15.0 / 3.6; // 4.17 m/s (~15 km/h)

  const climber = makeIntegrationRider({
    id: 'alpine-climber',
    distance: apexDist - 55,
    speed: climbSpeedMps,
    power: 380,
    cadence: 72,
    currentGradient: 0.125,
    posture: 'hoods',
    lane3dM: 0,
  });

  const gScratch = createGuidanceScratch();
  let maxBlendLambda = 0;
  let minEntryLane = 0;
  let maxApexLane = -99;
  let everCornerTucked = false;

  for (let f = 0; f < 900 && climber.distance < apexDist + 45; f++) {
    climber.distance += climbSpeedMps * dt;
    climber.pedalAngle = (climber.pedalAngle + (72 / 60) * Math.PI * 2 * dt) % (Math.PI * 2);

    spline.sampleRacingLineGuidance(climber.distance, climbSpeedMps, 1.0, gScratch);
    if (gScratch.blendLambda > maxBlendLambda) maxBlendLambda = gScratch.blendLambda;

    pack.update([climber], spline, dt, spline.totalDistanceM);
    renderer.update(
      [climber],
      spline,
      climber.id,
      dt,
      false,
      null,
      spline.totalDistanceM,
      [],
      null,
      climbCourse
    );

    const d = climber.dist3dM ?? climber.distance;
    const lane = climber.lane3dM ?? 0;
    if (d >= apexDist - 35 && d <= apexDist - 8) {
      if (lane < minEntryLane) minEntryLane = lane;
    }
    if (Math.abs(d - apexDist) <= 14) {
      if (lane > maxApexLane) maxApexLane = lane;
    }

    const vis = renderer.getRiderVisualState(climber.id)!;
    if (vis.cornerTuckActive) everCornerTucked = true;
  }

  assert.ok(
    maxBlendLambda < 0.05,
    `12.5% switchback climb at 15 km/h must keep blendLambda near 0 (got ${maxBlendLambda.toFixed(3)})`
  );
  assert.ok(
    minEntryLane > -0.60,
    `Climbing rider on dShort must NOT swing out to the far outside barrier before turn-in (minEntryLane=${minEntryLane.toFixed(2)}m)`
  );
  assert.ok(
    maxApexLane > 0.6 && maxApexLane <= 2.45,
    `Climbing rider must hug dShort with steep-hairpin inner-curb relief rather than scraping the extreme inside curb (maxApexLane=${maxApexLane.toFixed(2)}m)`
  );
  assert.equal(
    everCornerTucked,
    false,
    'Rider climbing a 12.5% switchback at 15 km/h must keep pedaling without engaging corner-tuck coasting'
  );

  renderer.dispose();
});

test('Wiggly Straight-Corridor: solver straight-lines ±1.1m 35-90m road wiggles in both dShort & dFast and solo 12 m/s leader holds straight world path with calm lean/steer', () => {
  const halfWidth = 3.25; // 6.5m wide road
  const margin = 0.60;
  const totalLenM = 560;
  const ds = 2.0;

  // Tapered ±1.1m multi-wavelength (44m + 84m) lateral road oscillation inside a straight corridor
  const wiggleX = (s: number): number => {
    const fadeIn = Math.max(0, Math.min(1, (s - 60) / 50));
    const fadeOut = Math.max(0, Math.min(1, (totalLenM - 60 - s) / 50));
    const env = fadeIn * fadeIn * (3 - 2 * fadeIn) * fadeOut * fadeOut * (3 - 2 * fadeOut);
    return env * 1.1 * (0.6 * Math.sin((2 * Math.PI * (s - 60)) / 44) + 0.4 * Math.sin((2 * Math.PI * (s - 60)) / 84));
  };

  // 1. Direct RacingLineSolver test
  const rawPts: RawCoursePoint[] = [];
  for (let s = 0; s <= totalLenM; s += ds) {
    const x = wiggleX(s);
    const z = -s;
    rawPts.push({ x, y: 100, z, halfWidthL: halfWidth, halfWidthR: halfWidth });
  }

  const lut = buildRacingLineLUT(rawPts, { ds: 2.0, edgeMargin: margin });
  let peakRoadCurv = 0;
  let maxShortWorldCurv = 0;
  let maxFastWorldCurv = 0;
  let maxBoundViolation = 0;
  const totalDistM = (lut.sampleCount - 1) * lut.ds;

  for (let i = 0; i < lut.sampleCount; i++) {
    const dM = i * lut.ds;
    const bound = halfWidth - margin;
    const viol = Math.max(Math.abs(lut.dShort[i]) - bound, Math.abs(lut.dFast[i]) - bound, 0);
    if (viol > maxBoundViolation) maxBoundViolation = viol;
    if (dM >= 110 && dM <= totalDistM - 110) {
      const kr = Math.abs(lut.curvature[i]);
      const ks = Math.abs(lut.kappaShort[i]);
      const kf = Math.abs(lut.kappaFast[i]);
      if (kr > peakRoadCurv) peakRoadCurv = kr;
      if (ks > maxShortWorldCurv) maxShortWorldCurv = ks;
      if (kf > maxFastWorldCurv) maxFastWorldCurv = kf;
    }
  }

  const shortReductionPct = ((peakRoadCurv - maxShortWorldCurv) / Math.max(1e-6, peakRoadCurv)) * 100;
  const fastReductionPct = ((peakRoadCurv - maxFastWorldCurv) / Math.max(1e-6, peakRoadCurv)) * 100;

  assert.ok(peakRoadCurv > 0.008, `Wiggly test road must have real centerline curvature (peakRoadCurv=${peakRoadCurv.toFixed(5)})`);
  assert.ok(
    maxBoundViolation <= 1e-4,
    `Solved lines must stay inside corridor bounds (maxViolation=${maxBoundViolation.toFixed(5)}m)`
  );
  assert.ok(
    maxShortWorldCurv < 0.001,
    `dShort must straight-line road wiggles (max |κ_short|=${maxShortWorldCurv.toFixed(5)} rad/m)`
  );
  assert.ok(
    maxFastWorldCurv < 0.001,
    `dFast must straight-line road wiggles (max |κ_fast|=${maxFastWorldCurv.toFixed(5)} rad/m)`
  );
  assert.ok(
    shortReductionPct > 85 && fastReductionPct > 85,
    `Peak road curvature must drop >85% in both lines (dShort=${shortReductionPct.toFixed(1)}%, dFast=${fastReductionPct.toFixed(1)}%)`
  );

  // 2. End-to-end CourseSpline3D + PackPositioning3D + PelotonRenderer3D solo leader at 12 m/s
  const metersPerDegLat = 111195;
  const lat0 = 45.0;
  const lon0 = 6.0;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const gpxPts: GpxTrackPoint[] = [];
  let gpxDist = 0;
  let px = wiggleX(0);
  let pz = 0;
  for (let s = 0; s <= totalLenM; s += 2.0) {
    const x = wiggleX(s);
    const z = s;
    if (s > 0) gpxDist += Math.hypot(x - px, z - pz);
    gpxPts.push({
      lat: lat0 + z / metersPerDegLat,
      lon: lon0 + x / (metersPerDegLat * cosLat),
      ele: 100,
      cumulativeDistanceMeters: gpxDist,
    });
    px = x;
    pz = z;
  }
  const wiggleCourse: CourseRoute = {
    id: 'wiggly-straight-corridor',
    name: 'Wiggly Straight Corridor',
    description: '6.5m road oscillating ±1.1m across 44m/84m wavelengths',
    theme: 'alpine',
    totalDistanceKm: gpxDist / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'sec-wiggle',
        name: 'Wiggly Straight',
        startKm: 0,
        endKm: gpxDist / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: gpxPts,
  };

  const spline = new CourseSpline3D(wiggleCourse, {
    stepMeters: 2.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });
  const pack = new PackPositioning3D();
  const renderer = new PelotonRenderer3D(4);
  const leader = makeIntegrationRider({
    id: 'wiggle-leader',
    isPlayer: true,
    distance: 40,
    speed: 12.0,
    power: 260,
    targetPower: 260,
    cadence: 90,
    currentGradient: 0,
    lane3dM: 0,
  });

  const dt = 1 / 60;
  const rf = createRoadFrame3D();
  const worldXs: number[] = [];
  const centerXs: number[] = [];
  let maxLeanDeg = 0;
  let maxSteerDeg = 0;
  const RAD_TO_DEG = 180 / Math.PI;

  for (let f = 0; f < 2400 && leader.distance < gpxDist - 80; f++) {
    leader.distance += leader.speed * dt;
    leader.pedalAngle = (leader.pedalAngle + (90 / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
    pack.update([leader], spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, wiggleCourse);
    renderer.update([leader], spline, leader.id, dt, false, null, spline.totalDistanceM, [], null, wiggleCourse, null, null, 0, pack);

    const d = leader.dist3dM ?? leader.distance;
    if (d >= 120 && d <= gpxDist - 120) {
      const lane = leader.lane3dM ?? 0;
      spline.sampleRoadFrame(d, lane, rf);
      worldXs.push(rf.position.x);
      spline.sampleRoadFrame(d, 0, rf);
      centerXs.push(rf.position.x);

      const vis = renderer.getRiderVisualState(leader.id)!;
      const leanDeg = Math.abs(vis.currentLean) * RAD_TO_DEG;
      const steerDeg = Math.abs(vis.smoothSteerAngleRad) * RAD_TO_DEG;
      if (leanDeg > maxLeanDeg) maxLeanDeg = leanDeg;
      if (steerDeg > maxSteerDeg) maxSteerDeg = steerDeg;
    }
  }
  renderer.dispose();

  const meanWorldX = worldXs.reduce((acc, v) => acc + v, 0) / Math.max(1, worldXs.length);
  let maxWorldWobbleM = 0;
  for (const wx of worldXs) {
    const dev = Math.abs(wx - meanWorldX);
    if (dev > maxWorldWobbleM) maxWorldWobbleM = dev;
  }
  const roadPeakToPeakM = Math.max(...centerXs) - Math.min(...centerXs);

  console.log(
    `[WiggleTest] peakRoadCurv=${peakRoadCurv.toFixed(5)} rad/m | ` +
    `dShort max|κ|=${maxShortWorldCurv.toFixed(5)} (-${shortReductionPct.toFixed(1)}%) | ` +
    `dFast max|κ|=${maxFastWorldCurv.toFixed(5)} (-${fastReductionPct.toFixed(1)}%) | ` +
    `roadP2P=${roadPeakToPeakM.toFixed(2)}m | leaderMaxWobble=${maxWorldWobbleM.toFixed(3)}m | ` +
    `maxLean=${maxLeanDeg.toFixed(2)}° | maxSteer=${maxSteerDeg.toFixed(2)}°`
  );

  assert.ok(roadPeakToPeakM > 1.7, `Road centerline must actually wiggle (peakToPeak=${roadPeakToPeakM.toFixed(2)}m)`);
  assert.ok(
    maxWorldWobbleM < 0.25,
    `Solo 12 m/s leader must track straight world-space path through wiggles (maxWorldWobble=${maxWorldWobbleM.toFixed(3)}m vs roadPeakToPeak=${roadPeakToPeakM.toFixed(2)}m)`
  );
  assert.ok(
    maxLeanDeg < 2.0,
    `Bike lean must stay calm while straight-lining road wiggles (maxLeanDeg=${maxLeanDeg.toFixed(2)}°)`
  );
  assert.ok(
    maxSteerDeg < 1.5,
    `Fork steer must stay calm without twitching through road wiggles (maxSteerDeg=${maxSteerDeg.toFixed(2)}°)`
  );
});

test('90° Bend & S-Curve Preservation: world-space solver carves full out-in-out apex arcs, cuts peak curvature, and stays strictly within [lMin, lMax]', () => {
  const halfWidth = 3.25;
  const margin = 0.60;
  const maxBound = halfWidth - margin;

  // 1. 90-degree right bend (R=30m)
  const bend90Pts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 120, halfWidth },
      { type: 'arc', radiusM: 30, angleRad: Math.PI * 0.5, dir: 1, halfWidth },
      { type: 'straight', lengthM: 120, halfWidth },
    ],
    stepM: 2.0,
  });
  const lut90 = buildRacingLineLUT(bend90Pts, { ds: 2.0, edgeMargin: margin });

  let minEntry90 = 0;
  let maxApex90 = -99;
  let minExit90 = 0;
  let peakRoad90 = 0;
  let peakFast90 = 0;
  for (let i = 0; i < lut90.sampleCount; i++) {
    const dM = i * lut90.ds;
    assert.ok(
      Math.abs(lut90.dShort[i]) <= maxBound + 1e-4 && Math.abs(lut90.dFast[i]) <= maxBound + 1e-4,
      `90° bend idx ${i} exceeded corridor bounds (dShort=${lut90.dShort[i].toFixed(3)}, dFast=${lut90.dFast[i].toFixed(3)}, bound=${maxBound})`
    );
    if (dM >= 75 && dM <= 122 && lut90.dFast[i] < minEntry90) minEntry90 = lut90.dFast[i];
    if (dM >= 132 && dM <= 156 && lut90.dFast[i] > maxApex90) maxApex90 = lut90.dFast[i];
    if (dM >= 165 && dM <= 215 && lut90.dFast[i] < minExit90) minExit90 = lut90.dFast[i];
    if (Math.abs(lut90.curvature[i]) > peakRoad90) peakRoad90 = Math.abs(lut90.curvature[i]);
    if (Math.abs(lut90.kappaFast[i]) > peakFast90) peakFast90 = Math.abs(lut90.kappaFast[i]);
  }
  assert.ok(minEntry90 < -0.8, `90° bend must swing outside on entry (minEntry=${minEntry90.toFixed(2)}m)`);
  assert.ok(maxApex90 > 1.8, `90° bend must clip inside apex (maxApex=${maxApex90.toFixed(2)}m)`);
  assert.ok(minExit90 < -0.8, `90° bend must track outside on exit (minExit=${minExit90.toFixed(2)}m)`);
  assert.ok(
    peakFast90 < peakRoad90 * 0.85,
    `90° bend out-in-out arc must cut peak curvature >15% (fast=${peakFast90.toFixed(4)} vs road=${peakRoad90.toFixed(4)})`
  );

  // 2. Linked S-curve (R=35m right -> 12m transition -> R=35m left)
  const sCurvePts = generatePolyline({
    segments: [
      { type: 'straight', lengthM: 120, halfWidth },
      { type: 'arc', radiusM: 35, angleRad: Math.PI * 0.45, dir: 1, halfWidth },
      { type: 'straight', lengthM: 12, halfWidth },
      { type: 'arc', radiusM: 35, angleRad: Math.PI * 0.45, dir: -1, halfWidth },
      { type: 'straight', lengthM: 120, halfWidth },
    ],
    stepM: 2.0,
  });
  const lutS = buildRacingLineLUT(sCurvePts, { ds: 2.0, edgeMargin: margin });

  let maxRightApex = -99;
  let minLeftApex = 99;
  let peakRoadS = 0;
  let peakFastS = 0;
  for (let i = 0; i < lutS.sampleCount; i++) {
    const dM = i * lutS.ds;
    assert.ok(
      Math.abs(lutS.dShort[i]) <= maxBound + 1e-4 && Math.abs(lutS.dFast[i]) <= maxBound + 1e-4,
      `S-curve idx ${i} exceeded corridor bounds (dShort=${lutS.dShort[i].toFixed(3)}, dFast=${lutS.dFast[i].toFixed(3)}, bound=${maxBound})`
    );
    if (dM >= 130 && dM <= 165 && lutS.dFast[i] > maxRightApex) maxRightApex = lutS.dFast[i];
    if (dM >= 185 && dM <= 225 && lutS.dFast[i] < minLeftApex) minLeftApex = lutS.dFast[i];
    if (Math.abs(lutS.curvature[i]) > peakRoadS) peakRoadS = Math.abs(lutS.curvature[i]);
    if (Math.abs(lutS.kappaFast[i]) > peakFastS) peakFastS = Math.abs(lutS.kappaFast[i]);
  }
  assert.ok(maxRightApex > 1.5, `S-curve Turn 1 must clip right inside apex (maxRightApex=${maxRightApex.toFixed(2)}m)`);
  assert.ok(minLeftApex < -1.5, `S-curve Turn 2 must clip left inside apex (minLeftApex=${minLeftApex.toFixed(2)}m)`);
  assert.ok(
    peakFastS < peakRoadS * 0.91,
    `S-curve must cut peak curvature >9% (fast=${peakFastS.toFixed(4)} vs road=${peakRoadS.toFixed(4)})`
  );
});

test('Byron Bay Lap 2 (40 km/h): blendLambda=1, idealLineOffsetNowM === dFast(s) within 0.02m, and solo/group riders track dFast cleanly through bends', () => {
  const byronPath = path.resolve('public/assets/aistudio/byron-bay-australia.route_1e86efa6.json');
  if (!fs.existsSync(byronPath)) {
    return;
  }
  const raw = JSON.parse(fs.readFileSync(byronPath, 'utf8'));
  assert.ok(raw?.route, 'Byron Bay fixture must contain raw.route');
  const course = { ...(raw.route as CourseRoute), laps: 10 };
  const spline = new CourseSpline3D(course);
  const lut = spline.getRacingLineLUT();
  const invDs = 1 / Math.max(1e-4, lut.ds);
  const maxIdx = lut.sampleCount - 1;
  const sampleLut = (arr: Float32Array, distM: number): number => {
    const wrapped = spline.wrapCourseDistance(distM);
    const fIdx = (wrapped - spline.minDistM) * invDs;
    const i0 = fIdx <= 0 ? 0 : fIdx >= maxIdx ? maxIdx : Math.floor(fIdx);
    const i1 = i0 < maxIdx ? i0 + 1 : maxIdx;
    const t = fIdx <= 0 ? 0 : fIdx >= maxIdx ? 0 : fIdx - i0;
    return arr[i0] * (1 - t) + arr[i1] * t;
  };

  const speedMps = 40 / 3.6;
  const dt = 1 / 60;
  const gs = createGuidanceScratch();

  const runScenario = (count: number) => {
    const pack = new PackPositioning3D();
    const riders = Array.from({ length: count }, (_, i) =>
      makeIntegrationRider({
        id: `byron-r-${i}`,
        isPlayer: i === 0,
        distance: 1580 - i * 2.2,
        speed: speedMps,
        power: 250,
        targetPower: 250,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: 0,
      })
    );

    let minLambda = 1;
    let maxIdealErr = 0;
    let maxApproachErr = 0;
    let maxCornerErr = 0;
    let maxTargetRenderErr = 0;

    for (let step = 0; step < 1400; step++) {
      for (const r of riders) {
        r.distance += speedMps * dt;
        r.speed = speedMps;
      }
      pack.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0, course);
      const st = pack.getRiderSpatialState(riders[0].id);
      if (!st) continue;
      const d = st.smoothBaseDistM;
      if (d >= 1665 && d <= 1765) {
        spline.sampleRacingLineGuidance(d, speedMps, 1.0, gs);
        const dFast = sampleLut(lut.dFast, d);
        const idealErr = Math.abs(st.idealLineOffsetNowM - dFast);
        const dfErr = Math.abs(st.renderLaneM - dFast);
        const trErr = Math.abs(st.renderLaneM - st.targetLaneM);

        if (gs.blendLambda < minLambda) minLambda = gs.blendLambda;
        if (idealErr > maxIdealErr) maxIdealErr = idealErr;
        if (d <= 1690 && dfErr > maxApproachErr) maxApproachErr = dfErr;
        if (dfErr > maxCornerErr) maxCornerErr = dfErr;
        if (trErr > maxTargetRenderErr) maxTargetRenderErr = trErr;
      }
      if (d > 1770) break;
    }

    assert.ok(
      minLambda >= 0.99,
      `Byron Bay Lap 2 @ 40 km/h (n=${count}) must keep blendLambda >= 0.99 (got ${minLambda.toFixed(3)})`
    );
    assert.ok(
      maxIdealErr <= 0.02,
      `Byron Bay Lap 2 @ 40 km/h (n=${count}) must keep idealLineOffsetNowM === dFast(s) within 0.02m (got ${maxIdealErr.toFixed(4)}m)`
    );
    assert.ok(
      maxApproachErr < 0.25,
      `Byron Bay Lap 2 @ 40 km/h (n=${count}) approach (1665-1690m) must track dFast within 0.25m (got ${maxApproachErr.toFixed(3)}m)`
    );
    assert.ok(
      maxCornerErr < 0.60 && maxTargetRenderErr < 0.60,
      `Byron Bay Lap 2 @ 40 km/h (n=${count}) hairpin exit (1665-1765m) must track dFast/target within 0.60m (df=${maxCornerErr.toFixed(3)}m, tr=${maxTargetRenderErr.toFixed(3)}m)`
    );
  };

  runScenario(1);
  runScenario(6);
});

test('Parabolic dFast arc & zero late-apex inward pinch on R=25m 90° bend and R=15m hairpin (flat & -4%)', () => {
  const cases = [
    { label: 'R=25m 90° flat', radiusM: 25, angleRad: Math.PI / 2, grade: 0, maxPeakDk: 0.00185, maxCurvReversal: 0.0012 },
    { label: 'R=25m 90° -4%', radiusM: 25, angleRad: Math.PI / 2, grade: -0.04, maxPeakDk: 0.00185, maxCurvReversal: 0.0012 },
    { label: 'R=15m 180° flat', radiusM: 15, angleRad: Math.PI, grade: 0, maxPeakDk: 0.00255, maxCurvReversal: 0.0025 },
    { label: 'R=15m 180° -4%', radiusM: 15, angleRad: Math.PI, grade: -0.04, maxPeakDk: 0.00315, maxCurvReversal: 0.0025 },
  ] as const;

  for (const c of cases) {
    const straight = 120;
    const arcLen = c.radiusM * c.angleRad;
    const pts = generatePolyline({
      stepM: 1.0,
      segments: [
        { type: 'straight', lengthM: straight, grade: c.grade, halfWidth: 3.75 },
        { type: 'arc', radiusM: c.radiusM, angleRad: c.angleRad, dir: 1, grade: c.grade, halfWidth: 3.75 },
        { type: 'straight', lengthM: straight, grade: c.grade, halfWidth: 3.75 },
      ],
    });
    const lut = buildRacingLineLUT(pts, { ds: 2.5, edgeMargin: 0.90 });

    let maxAbsD = 0;
    let peakK = 0;
    let peakKIdx = 0;
    let peakDk = 0;
    let apexDIdx = 0;
    let apexDVal = -Infinity;

    for (let i = 0; i < lut.sampleCount; i++) {
      const ad = Math.abs(lut.dFast[i]);
      if (ad > maxAbsD) maxAbsD = ad;
      const ak = Math.abs(lut.kappaFast[i]);
      if (ak > peakK) {
        peakK = ak;
        peakKIdx = i;
      }
      if (i > 0) {
        const dk = Math.abs(lut.kappaFast[i] - lut.kappaFast[i - 1]) / lut.ds;
        if (dk > peakDk) peakDk = dk;
      }
      const s = i * lut.ds;
      if (s >= straight - 10 && s <= straight + arcLen + 10 && lut.dFast[i] > apexDVal) {
        apexDVal = lut.dFast[i];
        apexDIdx = i;
      }
    }

    // 1. Margin discipline: |dFast| <= 2.85 m on 3.75 m half-width road with edgeMargin=0.90 m
    assert.ok(
      maxAbsD <= 2.85 + 1e-3,
      `${c.label}: |dFast| must stay <= 2.85m, got ${maxAbsD.toFixed(4)}m`
    );

    // 2. Lower curvature jerk than pre-fix baseline
    assert.ok(
      peakDk < c.maxPeakDk,
      `${c.label}: peak |dκ_fast/ds| should be < ${c.maxPeakDk}, got ${peakDk.toFixed(6)}`
    );

    // 3. Smooth parabolic curvature (unimodal |κ_fast| across the bend, zero double-peak/kink)
    const iStart = Math.max(1, Math.floor((straight - 25) / lut.ds));
    const iEnd = Math.min(lut.sampleCount - 2, Math.ceil((straight + arcLen + 25) / lut.ds));
    let maxCurvRev = 0;
    for (let i = iStart + 1; i <= iEnd; i++) {
      const dkMag = Math.abs(lut.kappaFast[i]) - Math.abs(lut.kappaFast[i - 1]);
      if (i <= peakKIdx && dkMag < 0) maxCurvRev = Math.max(maxCurvRev, -dkMag);
      if (i > peakKIdx && dkMag > 0) maxCurvRev = Math.max(maxCurvRev, dkMag);
    }
    assert.ok(
      maxCurvRev <= c.maxCurvReversal,
      `${c.label}: curvature magnitude should rise/unwind smoothly without kinks (max reversal ${maxCurvRev.toFixed(5)} > ${c.maxCurvReversal})`
    );

    // 4. Zero late-apex inward pinch: from apexDIdx (+d inside) to the outside exit extremum (-d outside),
    // dFast unwinds monotonically outward (never jerks back inward before reaching the exit)
    let exitOuterIdx = apexDIdx;
    let exitOuterVal = Infinity;
    const exitSearchEnd = Math.min(lut.sampleCount - 2, Math.ceil((straight + arcLen + 45) / lut.ds));
    for (let i = apexDIdx + 1; i <= exitSearchEnd; i++) {
      if (lut.dFast[i] < exitOuterVal) {
        exitOuterVal = lut.dFast[i];
        exitOuterIdx = i;
      }
    }
    assert.ok(exitOuterIdx > apexDIdx + 2, `${c.label}: expected clear outward exit unwind after apex`);
    let maxPostApexInwardDip = 0;
    for (let i = apexDIdx + 1; i <= exitOuterIdx; i++) {
      const dd = lut.dFast[i] - lut.dFast[i - 1];
      if (dd > maxPostApexInwardDip) maxPostApexInwardDip = dd;
    }
    assert.ok(
      maxPostApexInwardDip <= 0.02,
      `${c.label}: post-apex dFast should unwind smoothly without late inward pinch (got inward step +${maxPostApexInwardDip.toFixed(4)}m)`
    );
  }
});

test('No braking-induced dShort pinch on flat (0%) or downhill (-3%) corners at 25 km/h while 14 km/h 7% climb blends to dShort', () => {
  const buildCornerLut = (grade: number) => {
    const pts = generatePolyline({
      stepM: 1.5,
      segments: [
        { type: 'straight', lengthM: 100, grade, halfWidth: 3.75 },
        { type: 'arc', radiusM: 25, angleRad: Math.PI / 2, dir: 1, grade, halfWidth: 3.75 },
        { type: 'straight', lengthM: 100, grade, halfWidth: 3.75 },
      ],
    });
    return buildRacingLineLUT(pts, { ds: 2.5, edgeMargin: 0.90 });
  };

  const apexS = 100 + 25 * (Math.PI / 4);
  const scratch = createGuidanceScratch();

  const flatLut = buildCornerLut(0);
  sampleRacingLineGuidance(flatLut, apexS, 25 / 3.6, 1.0, scratch);
  assert.equal(
    scratch.blendLambda,
    1.0,
    `Flat 0% corner at 25 km/h must keep blendLambda === 1.0, got ${scratch.blendLambda}`
  );

  const downLut = buildCornerLut(-0.03);
  sampleRacingLineGuidance(downLut, apexS, 25 / 3.6, 1.0, scratch);
  assert.equal(
    scratch.blendLambda,
    1.0,
    `Downhill -3% corner at 25 km/h must keep blendLambda === 1.0, got ${scratch.blendLambda}`
  );

  // Even scrubbed to 20 km/h on -3% descent, flatDescentLambda keeps dFast pinned at 1.0
  sampleRacingLineGuidance(downLut, apexS, 20 / 3.6, 1.0, scratch);
  assert.equal(
    scratch.blendLambda,
    1.0,
    `Downhill -3% corner scrubbed to 20 km/h must still keep blendLambda === 1.0, got ${scratch.blendLambda}`
  );

  // Slow steep climb (14 km/h on +7% grade) still blends cleanly toward dShort
  const climbLut = buildCornerLut(0.07);
  sampleRacingLineGuidance(climbLut, apexS, 14 / 3.6, 1.0, scratch);
  assert.ok(
    scratch.blendLambda < 0.05,
    `Slow 14 km/h / +7% climb must blend cleanly toward dShort (blendLambda < 0.05), got ${scratch.blendLambda.toFixed(4)}`
  );
});

test('buildRacingLineLUT stays fast on a long 30 km multi-bend course with parabolic SOR iterations', () => {
  const segments: Array<
    | { type: 'straight'; lengthM: number; grade?: number; halfWidth?: number }
    | { type: 'arc'; radiusM: number; angleRad: number; dir: 1 | -1; grade?: number; halfWidth?: number }
  > = [];
  for (let i = 0; i < 40; i++) {
    const grade = i % 3 === 0 ? -0.04 : i % 3 === 1 ? 0.0 : 0.05;
    segments.push({ type: 'straight', lengthM: 600, grade, halfWidth: 3.75 });
    segments.push({
      type: 'arc',
      radiusM: i % 2 === 0 ? 25 : 45,
      angleRad: Math.PI / 2,
      dir: i % 2 === 0 ? 1 : -1,
      grade,
      halfWidth: 3.75,
    });
  }
  const pts = generatePolyline({ stepM: 5.0, segments });
  const t0 = performance.now();
  const lut = buildRacingLineLUT(pts, { ds: 2.5, edgeMargin: 0.90 });
  const elapsedMs = performance.now() - t0;

  assert.ok(lut.totalLength > 25000, `Expected >25 km course, got ${lut.totalLength.toFixed(0)} m`);
  assert.ok(elapsedMs < 750, `30 km buildRacingLineLUT took ${elapsedMs.toFixed(1)} ms (expected < 750 ms)`);
  for (let i = 0; i < lut.sampleCount; i += 25) {
    assert.ok(Number.isFinite(lut.dFast[i]) && Math.abs(lut.dFast[i]) <= 2.85 + 1e-2);
  }
});



