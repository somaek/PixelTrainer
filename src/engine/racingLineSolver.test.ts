/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRacingLineLUT,
  buildRacingLineLUTFromArrays,
  createGuidanceScratch,
  sampleRacingLineGuidance,
  type RawCoursePoint,
} from './racingLineSolver.ts';
import type { CourseRoute, GpxTrackPoint, RiderState } from '../game/types.ts';
import { stepPhysics } from '../game/physics.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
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
