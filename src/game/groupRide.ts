/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ProRiderDefinition } from './rosterData.ts';
import { PelotonGroup, RiderState, TeamOrder } from './types.ts';

export const GROUP_RIDE_TEAM_SIZE = 11; // Default suggested riders (Player + 10 closest-rated teammates)
export const GROUP_RIDE_MIN_PULL_DURATION_SEC = 15;
export const GROUP_RIDE_MAX_PULL_DURATION_SEC = 120;
export const GROUP_RIDE_PULL_DURATION_STEP_SEC = 15;
export const GROUP_RIDE_PULL_DURATION_SEC = 30.0;

export function clampGroupRidePullDuration(seconds?: number): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return GROUP_RIDE_PULL_DURATION_SEC;
  }
  const snapped =
    Math.round(seconds / GROUP_RIDE_PULL_DURATION_STEP_SEC) *
    GROUP_RIDE_PULL_DURATION_STEP_SEC;
  return Math.max(
    GROUP_RIDE_MIN_PULL_DURATION_SEC,
    Math.min(GROUP_RIDE_MAX_PULL_DURATION_SEC, snapped)
  );
}

export function stepGroupRidePullDuration(currentSec: number, deltaSteps: number): number {
  const clamped = clampGroupRidePullDuration(currentSec);
  return clampGroupRidePullDuration(
    clamped + deltaSteps * GROUP_RIDE_PULL_DURATION_STEP_SEC
  );
}

export function formatGroupRidePullDuration(seconds: number): string {
  const sec = clampGroupRidePullDuration(seconds);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

export interface GroupRideOrderMeta {
  order: TeamOrder;
  shortcut: string;
  label: string;
  shortLabel: string;
  hudZoneBadge: string;
  pullMultiplier: number;
  description: string;
}

export const GROUP_RIDE_ORDER_OPTIONS: readonly GroupRideOrderMeta[] = [
  {
    order: 'work',
    shortcut: '1',
    label: 'Easy Z2',
    shortLabel: 'Z2 75%',
    hudZoneBadge: 'Z2 · 75%',
    pullMultiplier: 0.75,
    description: 'Shortcut [1]: Easy Z2 ride — pulls taken at top of Zone 2 (75% CP)',
  },
  {
    order: 'sit-in',
    shortcut: '2',
    label: 'Tempo',
    shortLabel: 'Tempo 90%',
    hudZoneBadge: 'Z3 · 90%',
    pullMultiplier: 0.90,
    description: 'Shortcut [2]: Tempo ride — pulls taken at top end of Tempo (90% CP)',
  },
  {
    order: 'chase',
    shortcut: '3',
    label: 'Threshold',
    shortLabel: 'Thresh 100%',
    hudZoneBadge: 'Z4 · 100%',
    pullMultiplier: 1.00,
    description: 'Shortcut [3]: Threshold ride — pulls taken at Threshold (100% CP)',
  },
  {
    order: 'break',
    shortcut: '4',
    label: 'TTT',
    shortLabel: 'TTT 115%',
    hudZoneBadge: 'TTT · 115%',
    pullMultiplier: 1.15,
    description: 'Shortcut [4]: Team Time Trial — pulls taken at 115% CP',
  },
] as const;

const GROUP_RIDE_ORDER_MAP = new Map<TeamOrder, GroupRideOrderMeta>(
  GROUP_RIDE_ORDER_OPTIONS.map((opt) => [opt.order, opt])
);

export function getGroupRideOrderMeta(order?: TeamOrder): GroupRideOrderMeta {
  return GROUP_RIDE_ORDER_MAP.get(order || 'work') || GROUP_RIDE_ORDER_OPTIONS[0];
}

export function getGroupRidePullMultiplier(order?: TeamOrder): number {
  return getGroupRideOrderMeta(order).pullMultiplier;
}

export function computeGroupRidePullWatts(
  rider: Pick<RiderState, 'criticalPower' | 'maxSprintPower'>,
  order?: TeamOrder
): number {
  const mult = getGroupRidePullMultiplier(order);
  const raw = Math.round(rider.criticalPower * mult);
  const cap = rider.maxSprintPower > 0 ? rider.maxSprintPower : raw;
  return Math.max(80, Math.min(cap, raw));
}

export function isGroupRideRider(
  rider: Pick<RiderState, 'raceMode'> | undefined | null
): boolean {
  return rider?.raceMode === 'group-ride';
}

export function isGroupRideField(
  riders: ReadonlyArray<Pick<RiderState, 'raceMode'>>
): boolean {
  return riders.length > 0 && riders.some((r) => r.raceMode === 'group-ride');
}

export function isGroupRideGroup(
  group: PelotonGroup | undefined,
  riders: ReadonlyArray<Pick<RiderState, 'id' | 'raceMode'>>
): boolean {
  if (!group || group.riderIds.length === 0) return false;
  const idSet = new Set(group.riderIds);
  for (let i = 0; i < riders.length; i++) {
    if (idSet.has(riders[i].id) && riders[i].raceMode === 'group-ride') {
      return true;
    }
  }
  return false;
}

/**
 * Selects up to `maxTeammates` (default 10) riders from the exact same team as `playerDef`
 * ordered by closest 5-minute compound rating to `playerRating`.
 */
export function selectClosestRatingTeammates(
  playerDef: ProRiderDefinition,
  roster: ReadonlyArray<ProRiderDefinition>,
  getRating: (pro: ProRiderDefinition) => number,
  maxTeammates: number = GROUP_RIDE_TEAM_SIZE - 1
): ProRiderDefinition[] {
  const playerRating = getRating(playerDef);
  const sameTeam = roster.filter(
    (pro) => pro.id !== playerDef.id && pro.team === playerDef.team
  );

  const scored = sameTeam.map((pro) => ({
    pro,
    diff: Math.abs(getRating(pro) - playerRating),
  }));

  scored.sort((a, b) => {
    if (Math.abs(a.diff - b.diff) > 0.0001) return a.diff - b.diff;
    return a.pro.name.localeCompare(b.pro.name);
  });

  return scored.slice(0, Math.max(0, maxTeammates)).map((entry) => entry.pro);
}
