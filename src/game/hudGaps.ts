/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PelotonGroup } from './types.ts';
import { formatClockTimeGap, GapTrendDirection } from './raceTiming.ts';

export { formatClockTimeGap };

export interface GroupGapRowItem {
  kind: 'group';
  groupIndex: number; // 0-based index in groups[]
  groupNumber: number; // 1-based group number (1 = Leaders, 2 = Group 2, ...)
  groupId: string;
  leaderId: string;
  riderCount: number;
  isLeaderGroup: boolean;
  isPlayerGroup: boolean;
  intervalSeconds: number; // Front-to-front gap to the group immediately ahead (g - 1)
  cumulativeSeconds: number; // Front-to-front time gap behind Leaders (group 0)
  intervalConnectorText: string | null; // e.g. "| +10s"
  intervalClockText: string | null; // e.g. "| +0:14"
  clockGapText: string; // "" for Leaders, "+0:14" / "+1:25" for trailing groups
  gapTrend: GapTrendDirection; // 5s rolling trend ('closing' | 'opening' | 'steady')
  gapDelta5s: number; // 5s rolling delta in seconds
  labelText: string; // e.g. "Leaders (6)" or "Group 2 @ 10s (12)"
}

export interface GroupGapEllipsisItem {
  kind: 'ellipsis';
  key: string;
  hiddenGroupCount: number;
  fromGroupNumber: number;
  toGroupNumber: number;
}

export type GroupGapLadderEntry = GroupGapRowItem | GroupGapEllipsisItem;

/**
 * Formats seconds cleanly for legacy broadcast group gap display:
 * - < 100s -> "10s", "35s", "75s"
 * - >= 100s -> "1m40s", "2m05s"
 */
export function formatBroadcastGapSeconds(seconds: number): string {
  const sec = Math.max(0, Math.round(seconds));
  if (sec < 100) {
    return `${sec}s`;
  }
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m${rem.toString().padStart(2, '0')}s`;
}

/**
 * Formats elapsed race time cleanly for the broadcast HUD clock:
 * - < 1 hour -> "MM:SS" (e.g. "00:00", "01:05", "42:19")
 * - >= 1 hour -> "H:MM:SS" (e.g. "1:02:05")
 */
export function formatRaceElapsedTime(elapsedSeconds: number): string {
  const totalSec =
    typeof elapsedSeconds === 'number' && Number.isFinite(elapsedSeconds)
      ? Math.max(0, Math.floor(elapsedSeconds))
      : 0;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Builds the broadcast-style Groups & Time Gaps ladder for the right-hand Race Screen HUD.
 * Prefers cadence-smoothed front-to-front Virtual Timing Mat gaps when present on groups.
 */
export function buildGroupGapLadder(
  groups: PelotonGroup[],
  playerId: string,
  maxVisibleGroups: number = 5
): GroupGapLadderEntry[] {
  if (!groups || groups.length === 0) return [];

  const limit = Math.max(2, Math.floor(maxVisibleGroups));
  const playerIdx = groups.findIndex((g) => g.riderIds.includes(playerId));

  // Precompute mathematically consistent integer interval & front-to-front cumulative gaps
  const intervalSecs: number[] = new Array(groups.length).fill(0);
  const cumulativeSecs: number[] = new Array(groups.length).fill(0);

  for (let i = 1; i < groups.length; i++) {
    const g = groups[i];
    const hasTimingFrontToFront =
      typeof g.displayedGapToLeaderSeconds === 'number' ||
      typeof g.gapToLeaderSeconds === 'number';

    if (hasTimingFrontToFront) {
      const rawLeadGap = Number(g.displayedGapToLeaderSeconds ?? g.gapToLeaderSeconds ?? 0);
      const cumulative = rawLeadGap > 0 ? Math.max(1, Math.round(rawLeadGap)) : 0;
      cumulativeSecs[i] = Math.max(cumulativeSecs[i - 1], cumulative);
      intervalSecs[i] = Math.max(0, cumulativeSecs[i] - cumulativeSecs[i - 1]);
    } else {
      const rawGap = Number(g.gapToNextAheadSeconds ?? 0);
      const interval = rawGap > 0 ? Math.max(1, Math.round(rawGap)) : 0;
      intervalSecs[i] = interval;
      cumulativeSecs[i] = cumulativeSecs[i - 1] + interval;
    }
  }

  // Choose which group indices to show
  const selected = new Set<number>();
  if (groups.length <= limit) {
    for (let i = 0; i < groups.length; i++) selected.add(i);
  } else {
    selected.add(0);
    if (playerIdx >= 0) {
      selected.add(playerIdx);
    }

    const candidates: number[] = [];
    if (playerIdx > 0) candidates.push(playerIdx - 1);
    if (playerIdx >= 0 && playerIdx + 1 < groups.length) candidates.push(playerIdx + 1);
    for (let i = 1; i < groups.length; i++) {
      candidates.push(i);
    }

    for (const idx of candidates) {
      if (selected.size >= limit) break;
      selected.add(idx);
    }
  }

  const orderedIndices = Array.from(selected).sort((a, b) => a - b);
  const entries: GroupGapLadderEntry[] = [];

  for (let pos = 0; pos < orderedIndices.length; pos++) {
    const idx = orderedIndices[pos];
    const prevShownIdx = pos > 0 ? orderedIndices[pos - 1] : -1;

    if (pos > 0 && idx - prevShownIdx > 1) {
      entries.push({
        kind: 'ellipsis',
        key: `ellipsis-${prevShownIdx + 1}-${idx - 1}`,
        hiddenGroupCount: idx - prevShownIdx - 1,
        fromGroupNumber: prevShownIdx + 2,
        toGroupNumber: idx,
      });
    }

    const g = groups[idx];
    const groupNumber = idx + 1;
    const riderCount = g.riderIds.length;
    const isLeaderGroup = idx === 0;
    const isPlayerGroup = idx === playerIdx;
    const interval = intervalSecs[idx];
    const cumulative = cumulativeSecs[idx];

    const isConsecutiveFromPrev = pos > 0 && idx === prevShownIdx + 1;
    const intervalConnectorText =
      isConsecutiveFromPrev ? `| +${formatBroadcastGapSeconds(interval)}` : null;
    const intervalClockText =
      isConsecutiveFromPrev ? `| ${formatClockTimeGap(interval)}` : null;
    const clockGapText = isLeaderGroup ? '' : formatClockTimeGap(cumulative);

    const labelText = isLeaderGroup
      ? `Leaders (${riderCount})`
      : `Group ${groupNumber} @ ${formatBroadcastGapSeconds(cumulative)} (${riderCount})`;

    entries.push({
      kind: 'group',
      groupIndex: idx,
      groupNumber,
      groupId: g.id,
      leaderId: g.leaderId,
      riderCount,
      isLeaderGroup,
      isPlayerGroup,
      intervalSeconds: interval,
      cumulativeSeconds: cumulative,
      intervalConnectorText,
      intervalClockText,
      clockGapText,
      gapTrend: isLeaderGroup ? 'steady' : (g.gapTrend ?? 'steady'),
      gapDelta5s: isLeaderGroup ? 0 : (g.gapDelta5s ?? 0),
      labelText,
    });
  }

  // Trailing ellipsis if there are additional groups behind the last shown group
  const lastShown = orderedIndices[orderedIndices.length - 1];
  if (lastShown !== undefined && lastShown < groups.length - 1) {
    entries.push({
      kind: 'ellipsis',
      key: `ellipsis-tail-${lastShown + 1}-${groups.length - 1}`,
      hiddenGroupCount: groups.length - 1 - lastShown,
      fromGroupNumber: lastShown + 2,
      toGroupNumber: groups.length,
    });
  }

  return entries;
}
