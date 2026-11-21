/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert';
import { getElevationAtDistance, getGradientAtDistance, TRACK_TOTAL_DISTANCE_METERS } from './track.ts';
import { getRiderLastName } from './pixelRenderer.ts';
import { RaceFinisher } from './types.ts';

test('Undulating Road: Continuous elevation is smooth and valid across entire race course', () => {
  const step = 250; // sample every 250 meters
  let previousElevation = getElevationAtDistance(0);

  for (let dist = step; dist <= TRACK_TOTAL_DISTANCE_METERS; dist += step) {
    const elev = getElevationAtDistance(dist);
    assert.strictEqual(typeof elev, 'number');
    assert.ok(!isNaN(elev), `Elevation at ${dist}m must be a number`);
    assert.ok(elev >= 0, `Elevation at ${dist}m should not be negative`);

    // Ensure no catastrophic discontinuous jumps between adjacent 250m samples
    const deltaElev = Math.abs(elev - previousElevation);
    assert.ok(deltaElev < 100, `Step jump too abrupt at ${dist}m: delta ${deltaElev}m`);
    previousElevation = elev;

    const grad = getGradientAtDistance(dist);
    assert.strictEqual(typeof grad, 'number');
    assert.ok(!isNaN(grad));
    assert.ok(grad >= -0.30 && grad <= 0.35, `Gradient at ${dist}m out of realistic bounds: ${grad}`);
  }
});

test('Undulating Road: 1-meter fine-grained elevation change has zero step quantization jumps', () => {
  // Test over the summit transition at 29,000m and descent transition at 33,000m
  const ranges = [
    [28800, 29200], // Summit crest vertical curve
    [32800, 33200], // Descent sag vertical curve
    [47800, 48200], // Mur sprint vertical curve
  ];

  for (const [start, end] of ranges) {
    let prevElev = getElevationAtDistance(start);
    for (let d = start + 1; d <= end; d += 1) {
      const e = getElevationAtDistance(d);
      const diff = Math.abs(e - prevElev);
      // At 1-meter step on at most 15% grade, diff should never exceed 0.20m per meter
      assert.ok(diff < 0.20, `Unexpected jump of ${diff}m at distance ${d}m`);
      prevElev = e;
    }
  }
});

test('Finish Line Timing: Deltas format correctly (Winner, ST, and time gap)', () => {
  const winnerFinishTime = 3600.0; // 1 hour

  const formatDelta = (riderFinishTime: number, winnerTime: number) => {
    if (riderFinishTime === winnerTime) return 'Winner';
    const deltaSec = riderFinishTime - winnerTime;
    if (deltaSec < 0.25) return 'ST';
    const m = Math.floor(deltaSec / 60);
    const s = Math.floor(deltaSec % 60);
    const dec = Math.round((deltaSec % 1) * 10) % 10;
    return `+${m > 0 ? `${m}:` : ''}${s.toString().padStart(m > 0 ? 2 : 1, '0')}.${dec}`;
  };

  assert.strictEqual(formatDelta(3600.0, winnerFinishTime), 'Winner');
  assert.strictEqual(formatDelta(3600.15, winnerFinishTime), 'ST');
  assert.strictEqual(formatDelta(3604.2, winnerFinishTime), '+4.2');
  assert.strictEqual(formatDelta(3675.8, winnerFinishTime), '+1:15.8');
  assert.strictEqual(formatDelta(3725.0, winnerFinishTime), '+2:05.0');
});

test('Podium Graphic: Surnames are correctly extracted for pro riders on podium', () => {
  assert.strictEqual(getRiderLastName('Tadej Pogacar'), 'Pogacar');
  assert.strictEqual(getRiderLastName('Jonas Vingegaard'), 'Vingegaard');
  assert.strictEqual(getRiderLastName('Remco Evenepoel'), 'Evenepoel');
  assert.strictEqual(getRiderLastName('Wout van Aert'), 'van Aert');
  assert.strictEqual(getRiderLastName('Mathieu van der Poel'), 'van der Poel');
  assert.strictEqual(getRiderLastName('Juan Ayuso'), 'Ayuso');
});
