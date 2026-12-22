/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHEVRON_MAX_SIGNS,
  CHEVRON_MIN_SIGNS,
  GUARDRAIL_CENTER_HEIGHT_M,
  GUARDRAIL_POST_SPACING_M,
  RoadsideFurnitureV2,
  buildWBeamGuardrailGeometry,
  computeChevronPlacements,
  detectGuardrailRuns,
  detectSwitchbackCurves,
  type FurnitureSide,
  type FurnitureSplineLike,
} from './RoadsideFurnitureV2.ts';
import type { CourseRoute } from '../game/types.ts';

function makeStraightSpline(
  lengthM: number,
  options: {
    wallFn?: (distM: number, side: FurnitureSide) => boolean;
    liftFn?: (distM: number) => number;
    lowerRoadYFn?: (distM: number, side: FurnitureSide) => number;
    junctions?: FurnitureSplineLike['roadJunctions'];
  } = {}
): FurnitureSplineLike {
  return {
    totalDistanceM: lengthM,
    roadJunctions: options.junctions,
    sampleRoadFrame(distM, _laneOffsetM, out) {
      out.position.x = 0;
      out.position.y = 0;
      out.position.z = -distM;
      out.tangent.x = 0;
      out.tangent.y = 0;
      out.tangent.z = -1;
      out.right.x = 1;
      out.right.y = 0;
      out.right.z = 0;
      out.up.x = 0;
      out.up.y = 1;
      out.up.z = 0;
      out.grade = 0;
      out.curvature = 0;
      return out;
    },
    hasRetainingWallAtDistance(distM, side) {
      return options.wallFn ? options.wallFn(distM, side) : false;
    },
    getCrossingSecondaryLiftAtDistance(distM) {
      return options.liftFn ? options.liftFn(distM) : 0;
    },
    sampleSwitchbackSideAtDistance(distM, side, out) {
      out.clearanceM = 20;
      out.lowerRoadY = options.lowerRoadYFn ? options.lowerRoadYFn(distM, side) : Number.NaN;
      out.hasUpperRoad = false;
      out.hasRetainingWall = options.wallFn ? options.wallFn(distM, side) : false;
      return out;
    },
  };
}

/** Builds a smooth polyline spline with straight segments and constant-radius circular arcs. */
function makeSwitchbackClimbSpline(
  segments: ReadonlyArray<
    | { kind: 'straight'; lengthM: number; grade?: number }
    | { kind: 'arc'; radiusM: number; angleDeg: number; turnSign: 1 | -1; grade?: number }
  >,
  wallFn?: (distM: number, side: FurnitureSide) => boolean
): FurnitureSplineLike {
  const sampleStep = 0.5;
  const xs: number[] = [0];
  const ys: number[] = [0];
  const zs: number[] = [0];
  const ds: number[] = [0];
  const txs: number[] = [0];
  const tzs: number[] = [-1];

  let x = 0;
  let y = 0;
  let z = 0;
  let heading = 0; // 0 = -Z (north); positive heading turns RIGHT (+X)
  let d = 0;

  for (const seg of segments) {
    const grade = seg.grade ?? 0.07;
    const len =
      seg.kind === 'straight'
        ? seg.lengthM
        : seg.radiusM * ((Math.abs(seg.angleDeg) * Math.PI) / 180);
    const steps = Math.max(1, Math.ceil(len / sampleStep));
    const stepLen = len / steps;
    const dHeading =
      seg.kind === 'straight'
        ? 0
        : (seg.turnSign * ((Math.abs(seg.angleDeg) * Math.PI) / 180)) / steps;

    for (let i = 0; i < steps; i++) {
      heading += dHeading * 0.5;
      const tx = Math.sin(heading);
      const tz = -Math.cos(heading);
      x += tx * stepLen;
      z += tz * stepLen;
      y += grade * stepLen;
      d += stepLen;
      heading += dHeading * 0.5;

      xs.push(x);
      ys.push(y);
      zs.push(z);
      ds.push(d);
      txs.push(Math.sin(heading));
      tzs.push(-Math.cos(heading));
    }
  }

  const totalDistanceM = d;

  return {
    totalDistanceM,
    sampleRoadFrame(distM, _laneOffsetM, out) {
      const clamped = Math.max(0, Math.min(totalDistanceM, distM));
      const approxIdx = Math.max(
        0,
        Math.min(ds.length - 1, Math.round((clamped / totalDistanceM) * (ds.length - 1)))
      );
      let i = approxIdx;
      while (i < ds.length - 2 && ds[i + 1] < clamped) i++;
      while (i > 0 && ds[i] > clamped) i--;
      const span = Math.max(1e-6, ds[i + 1] - ds[i]);
      const t = Math.max(0, Math.min(1, (clamped - ds[i]) / span));

      const px = xs[i] + (xs[i + 1] - xs[i]) * t;
      const py = ys[i] + (ys[i + 1] - ys[i]) * t;
      const pz = zs[i] + (zs[i + 1] - zs[i]) * t;
      const rawTx = txs[i] + (txs[i + 1] - txs[i]) * t;
      const rawTz = tzs[i] + (tzs[i + 1] - tzs[i]) * t;
      const tLen = Math.hypot(rawTx, rawTz) || 1;
      const tx = rawTx / tLen;
      const tz = rawTz / tLen;

      out.position.x = px;
      out.position.y = py;
      out.position.z = pz;
      out.tangent.x = tx;
      out.tangent.y = 0;
      out.tangent.z = tz;
      // Right-handed +Y up: right = tangent x up = (-tz, 0, tx)
      out.right.x = -tz;
      out.right.y = 0;
      out.right.z = tx;
      out.up.x = 0;
      out.up.y = 1;
      out.up.z = 0;
      out.grade = 0.07;
      out.curvature = 0;
      return out;
    },
    hasRetainingWallAtDistance(distM, side) {
      return wallFn ? wallFn(distM, side) : false;
    },
    getCrossingSecondaryLiftAtDistance: () => 0,
  };
}

function makeCourse(overrides: Partial<CourseRoute> = {}): CourseRoute {
  return {
    id: 'test-climb',
    name: 'Test Alpine Climb',
    totalDistanceKm: 2,
    sectors: [],
    points: [],
    ...overrides,
  } as unknown as CourseRoute;
}

test('detectGuardrailRuns triggers only on bridges, >4.0m drop walls, >4.8m @ 8m or >8.5m @ 14m drop-offs', () => {
  const spline = makeStraightSpline(300, {
    wallFn: (d, side) =>
      (side === 1 && d >= 20 && d <= 60) || // wall with 4.5m drop -> triggers
      (side === 1 && d >= 70 && d <= 105), // wall with 0m drop -> must NOT trigger
  });
  const course = makeCourse({
    structureSpans: [
      { type: 'bridge', startM: 120, endM: 155 },
      { type: 'tunnel', startM: 170, endM: 215 },
    ] as CourseRoute['structureSpans'],
  });

  // Left side:
  //   10..55m: 4.0m drop (too shallow -> must NOT trigger)
  //   65..115m: 5.2m drop @ 8m -> triggers
  //   225..280m: 2.0m @ 8m, 9.2m @ 14m -> triggers via 14m rule
  //   170..215m: 8.0m drop inside tunnel -> must be skipped
  const sampler = (x: number, z: number) => {
    const dist = -z;
    if (x > 0 && dist >= 20 && dist <= 60) return -4.5;
    if (x > 0 && dist >= 70 && dist <= 105) return -1.5;
    if (x < 0 && dist >= 10 && dist <= 55) return -4.0;
    if (x < 0 && dist >= 65 && dist <= 115) return -5.2;
    if (x < 0 && dist >= 225 && dist <= 280) return x < -13 ? -9.2 : -2.0;
    if (x < 0 && dist >= 170 && dist <= 215) return -8.0;
    return 0;
  };

  const runsUltra = detectGuardrailRuns(spline, course, 'ultra', sampler);
  assert.ok(
    runsUltra.some((r) => r.side === 1 && r.hasRetainingWall && r.startM <= 22 && r.endM >= 58),
    'right retaining wall with >4.0m drop should produce a guardrail run'
  );
  assert.ok(
    !runsUltra.some((r) => r.side === 1 && r.startM >= 68 && r.endM <= 107),
    'retaining wall with only 1.5m drop must NOT auto-trigger guardrails'
  );
  assert.ok(
    runsUltra.some((r) => r.side === 1 && r.isBridge && r.startM <= 122 && r.endM >= 153),
    'bridge span should produce a guardrail run'
  );
  assert.ok(
    !runsUltra.some((r) => r.side === -1 && r.startM >= 8 && r.endM <= 57),
    'shallow 4.0m drop must NOT trigger guardrails'
  );
  assert.ok(
    runsUltra.some((r) => r.side === -1 && r.startM >= 63 && r.endM <= 117),
    'left steep drop-off >4.8m @ 8m should produce a guardrail run'
  );
  assert.ok(
    runsUltra.some((r) => r.side === -1 && r.startM >= 223 && r.endM <= 282),
    'left deep drop-off >8.5m @ 14m should produce a guardrail run'
  );
  assert.ok(
    !runsUltra.some((r) => r.startM >= 168 && r.endM <= 218),
    'tunnel span must be skipped'
  );

  // Low preset: guardrails ONLY on bridges & retaining walls with >4.0m drop (not bare DEM drop-off)
  const runsLow = detectGuardrailRuns(spline, course, 'low', sampler);
  assert.ok(
    !runsLow.some((r) => r.side === -1 && r.startM >= 63 && r.endM <= 117),
    'low preset must skip pure DEM drop-off outside bridge/retaining wall'
  );
  assert.ok(runsLow.some((r) => r.hasRetainingWall));
  assert.ok(runsLow.some((r) => r.isBridge));
});

test('detectGuardrailRuns bridges <16m gaps only when drop >3.5m, drops <24m orphans, and skips junctions', () => {
  const spline = makeStraightSpline(260, {
    wallFn: (d, side) => {
      if (side !== 1) return false;
      // Two segments separated by a 10m gap (34..44m) where drop stays 3.8m -> bridges into ONE run
      if ((d >= 10 && d <= 34) || (d >= 44 && d <= 72)) return true;
      // Two segments separated by a 10m gap (96..106m) where drop recovers to 1.0m -> stays separate (both <24m -> dropped)
      if ((d >= 80 && d <= 96) || (d >= 106 && d <= 122)) return true;
      // Orphan 18m run (< 24m min) -> must be discarded
      if (d >= 135 && d <= 153) return true;
      // Segment crossing a road junction at 210m -> must be cut out
      if (d >= 180 && d <= 240) return true;
      return false;
    },
    junctions: [{ pass1DistM: 210, pass2DistM: 500, radiusM: 10 }],
  });

  const sampler = (x: number, z: number) => {
    const dist = -z;
    if (x <= 0) return 0;
    if (dist >= 10 && dist <= 34) return -5.5;
    if (dist > 34 && dist < 44) return -3.8; // > 3.5m -> gap bridges
    if (dist >= 44 && dist <= 72) return -5.5;
    if (dist >= 80 && dist <= 96) return -5.5;
    if (dist > 96 && dist < 106) return -1.0; // <= 3.5m -> gap must NOT bridge
    if (dist >= 106 && dist <= 122) return -5.5;
    if (dist >= 135 && dist <= 240) return -5.5;
    return 0;
  };

  const runs = detectGuardrailRuns(spline, makeCourse(), 'high', sampler);
  const rightRuns = runs.filter((r) => r.side === 1);
  assert.ok(
    rightRuns.some((r) => r.startM <= 11 && r.endM >= 71),
    '10m gap with >3.5m drop should merge into one continuous run'
  );
  assert.ok(
    !rightRuns.some((r) => r.startM >= 78 && r.endM <= 124),
    '10m gap with shallow 1.0m drop must not bridge, and resulting <24m halves must drop'
  );
  assert.ok(
    !rightRuns.some((r) => r.startM >= 133 && r.endM <= 155),
    '18m orphan run (<24m) must be discarded'
  );
  assert.ok(
    !rightRuns.some((r) => r.startM < 210 && r.endM > 210),
    'junction footprint must suppress guardrails across pass1DistM'
  );
});

test('buildWBeamGuardrailGeometry builds valid corrugated strip, flared terminals, and 4m posts', () => {
  const spline = makeStraightSpline(100, {
    wallFn: (d, side) => side === 1 && d >= 10 && d <= 70,
  });
  const course = makeCourse();
  const steepSampler = (x: number, z: number) => {
    const dist = -z;
    return x > 0 && dist >= 10 && dist <= 70 ? -5.5 : 0;
  };
  const runs = detectGuardrailRuns(spline, course, 'ultra', steepSampler);
  const built = buildWBeamGuardrailGeometry(runs, spline, course);

  assert.equal(runs.length, 1);
  assert.ok(built.vertexCount > 100);
  assert.ok(built.triangleCount > 100);

  const pos = built.geometry.getAttribute('position');
  const nrm = built.geometry.getAttribute('normal');
  let nonZeroNormals = 0;
  let minStartY = Infinity;
  let maxMidY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
    const nx = nrm.getX(i);
    const ny = nrm.getY(i);
    const nz = nrm.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    assert.ok(Number.isFinite(nLen));
    if (nLen > 0.5) nonZeroNormals++;
    if (-z <= 10.5) minStartY = Math.min(minStartY, y);
    if (-z >= 35 && -z <= 45) maxMidY = Math.max(maxMidY, y);
  }
  assert.equal(nonZeroNormals, pos.count, 'every vertex normal must be crisp and non-zero');
  assert.ok(
    minStartY < maxMidY - GUARDRAIL_CENTER_HEIGHT_M * 0.65,
    'end terminal must slope cleanly downward into the verge'
  );

  // 60m run with posts every 4.0m (minus 1.5m inset each end = 57m -> ~15 posts)
  const expectedPosts = Math.floor(57 / GUARDRAIL_POST_SPACING_M) + 1;
  assert.ok(
    Math.abs(built.posts.length - expectedPosts) <= 2,
    `expected ~${expectedPosts} posts, got ${built.posts.length}`
  );

  built.geometry.dispose();
});

test('detectSwitchbackCurves & computeChevronPlacements handle hairpins, outside arcs, and Low preset', () => {
  const climb = makeSwitchbackClimbSpline(
    [
      { kind: 'straight', lengthM: 80 },
      // Hairpin RIGHT R=22m, 160 deg (outside is LEFT = -1)
      { kind: 'arc', radiusM: 22, angleDeg: 160, turnSign: 1 },
      { kind: 'straight', lengthM: 120 },
      // Sweeping bend LEFT R=44m, 95 deg (outside is RIGHT = +1)
      { kind: 'arc', radiusM: 44, angleDeg: 95, turnSign: -1 },
      { kind: 'straight', lengthM: 80 },
      // Gentle bend R=120m, 45 deg (must NOT trigger chevrons)
      { kind: 'arc', radiusM: 120, angleDeg: 45, turnSign: 1 },
      { kind: 'straight', lengthM: 60 },
    ],
    (d, side) => (side === -1 && d >= 75 && d <= 155) || (side === 1 && d >= 260 && d <= 360)
  );
  const course = makeCourse();

  const curvesHigh = detectSwitchbackCurves(climb, course, 'high');
  assert.equal(curvesHigh.length, 2, 'should detect both R=22m and R=44m bends, skipping R=120m');
  assert.equal(curvesHigh[0].turnSign, 1);
  assert.equal(curvesHigh[0].outsideSide, -1, 'outside of right turn must be left edge');
  assert.equal(curvesHigh[1].turnSign, -1);
  assert.equal(curvesHigh[1].outsideSide, 1, 'outside of left turn must be right edge');

  // Low preset only triggers on R < 35 m
  const curvesLow = detectSwitchbackCurves(climb, course, 'low');
  assert.equal(curvesLow.length, 1, 'low preset must only place chevrons on R < 35m hairpins');
  assert.ok(curvesLow[0].minRadiusM < 35);

  const steepSampler = () => -10.0;
  const runs = detectGuardrailRuns(climb, course, 'high', steepSampler);
  const placements = computeChevronPlacements(curvesHigh, runs, climb, course, steepSampler);
  const leftCurveSigns = placements.filter((p) => p.arrowDirection === 'right');
  const rightCurveSigns = placements.filter((p) => p.arrowDirection === 'left');

  assert.ok(leftCurveSigns.length >= CHEVRON_MIN_SIGNS && leftCurveSigns.length <= CHEVRON_MAX_SIGNS);
  assert.ok(rightCurveSigns.length >= CHEVRON_MIN_SIGNS && rightCurveSigns.length <= CHEVRON_MAX_SIGNS);

  // Verify every chevron faces oncoming riders (dot(faceNormal, -tangent) > 0.85)
  const frame = {
    position: { x: 0, y: 0, z: 0 },
    tangent: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    grade: 0,
    curvature: 0,
    overlapType: 'none' as const,
    isCanonicalPass: true,
    twoWayBlend: 0,
  };
  for (const p of placements) {
    climb.sampleRoadFrame(p.distM, 0, frame as never);
    const fx = Math.sin(p.yaw);
    const fz = Math.cos(p.yaw);
    const facingOncomingDot = fx * -frame.tangent.x + fz * -frame.tangent.z;
    assert.ok(
      facingOncomingDot > 0.9,
      `chevron must face oncoming riders (got dot=${facingOncomingDot.toFixed(3)})`
    );
  }

  // Verify RoadsideFurnitureV2 stays <= 4 draw calls and reports realistic metrics
  const furniture = new RoadsideFurnitureV2('ultra', 4);
  const stats = furniture.buildForCourse(climb as never, course, steepSampler);
  assert.ok(stats.drawCalls <= 4, `draw call budget exceeded: ${stats.drawCalls}`);
  assert.equal(stats.drawCalls, 4, 'full climb with rails+posts+both chevrons uses 4 draw calls');
  console.log('[furniture-v2-test-climb]', JSON.stringify(stats));
  furniture.dispose();
});
