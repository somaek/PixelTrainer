import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroupGapLadder, formatBroadcastGapSeconds, formatRaceElapsedTime } from './hudGaps.ts';
import { PelotonGroup } from './types.ts';

function makeGroup(
  idx: number,
  riderCount: number,
  gapToNextAheadSeconds: number,
  includePlayer = false
): PelotonGroup {
  const riderIds = Array.from({ length: riderCount }, (_, r) =>
    includePlayer && r === 0 ? 'player-1' : `g${idx}-r${r}`
  );
  return {
    id: `group-${idx + 1}`,
    name: idx === 0 ? 'Leaders' : `Group ${idx + 1}`,
    riderIds,
    leaderId: riderIds[0],
    avgSpeed: 12,
    leadDistance: 10000 - idx * 120,
    gapToNextAheadMeters: gapToNextAheadSeconds * 12,
    gapToNextAheadSeconds,
  };
}

test('buildGroupGapLadder formats exact broadcast group ladder and cumulative time gaps', () => {
  const groups: PelotonGroup[] = [
    makeGroup(0, 6, 0, false),
    makeGroup(1, 12, 10, true),
    makeGroup(2, 20, 25, false),
  ];

  const ladder = buildGroupGapLadder(groups, 'player-1', 5);
  assert.equal(ladder.length, 3);

  assert.equal(ladder[0].kind, 'group');
  if (ladder[0].kind === 'group') {
    assert.equal(ladder[0].labelText, 'Leaders (6)');
    assert.equal(ladder[0].intervalConnectorText, null);
    assert.equal(ladder[0].isPlayerGroup, false);
  }

  assert.equal(ladder[1].kind, 'group');
  if (ladder[1].kind === 'group') {
    assert.equal(ladder[1].intervalConnectorText, '| +10s');
    assert.equal(ladder[1].labelText, 'Group 2 @ 10s (12)');
    assert.equal(ladder[1].isPlayerGroup, true);
  }

  assert.equal(ladder[2].kind, 'group');
  if (ladder[2].kind === 'group') {
    assert.equal(ladder[2].intervalConnectorText, '| +25s');
    assert.equal(ladder[2].labelText, 'Group 3 @ 35s (20)');
    assert.equal(ladder[2].isPlayerGroup, false);
  }
});

test('buildGroupGapLadder always keeps Leaders and player group with ellipsis when > maxVisibleGroups', () => {
  // 8 groups, player is in Group 8 (index 7)
  const groups: PelotonGroup[] = [
    makeGroup(0, 4, 0),
    makeGroup(1, 6, 8),
    makeGroup(2, 10, 12),
    makeGroup(3, 5, 15),
    makeGroup(4, 3, 9),
    makeGroup(5, 4, 14),
    makeGroup(6, 3, 11),
    makeGroup(7, 5, 18, true),
  ];

  const ladder = buildGroupGapLadder(groups, 'player-1', 5);
  const groupRows = ladder.filter((e) => e.kind === 'group');
  const ellipses = ladder.filter((e) => e.kind === 'ellipsis');

  assert.equal(groupRows.length, 5);
  assert.ok(ellipses.length >= 1, 'Should insert ellipsis for omitted middle groups');
  assert.ok(groupRows.some((r) => r.isLeaderGroup), 'Must always include Leaders');
  assert.ok(groupRows.some((r) => r.isPlayerGroup), 'Must always include player group');

  // Group 8 follows Group 7 consecutively so its "| +18s" connector is preserved!
  const playerRow = groupRows.find((r) => r.isPlayerGroup)!;
  assert.equal(playerRow.intervalConnectorText, '| +18s');
  assert.equal(playerRow.labelText, 'Group 8 @ 87s (5)');
});

test('buildGroupGapLadder inserts both middle and trailing ellipses when player is in middle of 9 groups', () => {
  const groups: PelotonGroup[] = [
    makeGroup(0, 5, 0),
    makeGroup(1, 8, 10),
    makeGroup(2, 6, 15),
    makeGroup(3, 4, 12),
    makeGroup(4, 7, 20, true), // Group 5 (player)
    makeGroup(5, 5, 14),
    makeGroup(6, 3, 22),
    makeGroup(7, 4, 19),
    makeGroup(8, 2, 30),
  ];

  const ladder = buildGroupGapLadder(groups, 'player-1', 5);
  const groupIndices = ladder.filter((e) => e.kind === 'group').map((e) => e.groupIndex);
  // Selected should be Leaders (0), Group 2 (1), Group 4 (3), Group 5 (4 player), Group 6 (5)
  assert.deepEqual(groupIndices, [0, 1, 3, 4, 5]);
  assert.equal(ladder[ladder.length - 1].kind, 'ellipsis');
});

test('formatBroadcastGapSeconds formats sub-100s as seconds and >=100s as minutes+seconds', () => {
  assert.equal(formatBroadcastGapSeconds(10), '10s');
  assert.equal(formatBroadcastGapSeconds(35), '35s');
  assert.equal(formatBroadcastGapSeconds(125), '2m05s');
});

test('formatRaceElapsedTime formats MM:SS under 1h, H:MM:SS at >= 1h, and clamps invalid values', () => {
  assert.equal(formatRaceElapsedTime(0), '00:00');
  assert.equal(formatRaceElapsedTime(5.9), '00:05');
  assert.equal(formatRaceElapsedTime(65), '01:05');
  assert.equal(formatRaceElapsedTime(3599), '59:59');
  assert.equal(formatRaceElapsedTime(3600), '1:00:00');
  assert.equal(formatRaceElapsedTime(3665), '1:01:05');
  assert.equal(formatRaceElapsedTime(-12), '00:00');
  assert.equal(formatRaceElapsedTime(Number.NaN), '00:00');
});
