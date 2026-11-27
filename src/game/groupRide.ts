/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ProRiderDefinition } from './rosterData.ts';
import { AeroPosture, PelotonGroup, RiderState, TeamOrder } from './types.ts';
import {
  DRIVETRAIN_EFFICIENCY,
  WHEEL_ROTATIONAL_INERTIA_MASS,
  calculateAeroForce,
  calculateEffectiveCda,
  calculateGravityForce,
  calculateRollingResistanceForce,
} from './physics.ts';

export const GROUP_RIDE_DEFAULT_COMPANIONS = 8;
export const GROUP_RIDE_TEAM_SIZE = GROUP_RIDE_DEFAULT_COMPANIONS + 1; // Default riders (Player + 8 closest-rated companions)
export const GROUP_RIDE_COMPANION_PRESETS = [3, 5, 8, 12] as const;
export const GROUP_RIDE_MIN_PULL_DURATION_SEC = 15;
export const GROUP_RIDE_MAX_PULL_DURATION_SEC = 120;
export const GROUP_RIDE_PULL_DURATION_STEP_SEC = 15;
export const GROUP_RIDE_PULL_DURATION_SEC = 30.0;

export const GROUP_RIDE_DEFAULT_ORDER: TeamOrder = 'warmup';

export const GROUP_RIDE_REGROUP_DELAY_SEC = 30;
export const GROUP_RIDE_REGROUP_FRONT_Z1_RATIO = 0.55;
export const GROUP_RIDE_REGROUP_CHASE_Z4_RATIO = 1.00;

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
  matchPlayerSpeed?: boolean;
  description: string;
}

export const GROUP_RIDE_ORDER_OPTIONS: readonly GroupRideOrderMeta[] = [
  {
    order: 'warmup',
    shortcut: '1',
    label: 'Warmup / Cooldown',
    shortLabel: 'Warmup',
    hudZoneBadge: 'WARMUP',
    pullMultiplier: 0.60,
    matchPlayerSpeed: true,
    description:
      'Shortcut [1]: Warmup / Cooldown — group matches your speed so you can spin up or cool down freely',
  },
  {
    order: 'work',
    shortcut: '2',
    label: 'Easy Z2',
    shortLabel: 'Z2 75%',
    hudZoneBadge: 'Z2 · 75%',
    pullMultiplier: 0.75,
    description: 'Shortcut [2]: Easy Z2 ride — pulls taken at top of Zone 2 (75% CP)',
  },
  {
    order: 'sit-in',
    shortcut: '3',
    label: 'Tempo',
    shortLabel: 'Tempo 90%',
    hudZoneBadge: 'Z3 · 90%',
    pullMultiplier: 0.90,
    description: 'Shortcut [3]: Tempo ride — pulls taken at top end of Tempo (90% CP)',
  },
  {
    order: 'chase',
    shortcut: '4',
    label: 'Threshold',
    shortLabel: 'Thresh 100%',
    hudZoneBadge: 'Z4 · 100%',
    pullMultiplier: 1.00,
    description: 'Shortcut [4]: Threshold ride — pulls taken at Threshold (100% CP)',
  },
  {
    order: 'break',
    shortcut: '5',
    label: 'TTT',
    shortLabel: 'TTT 115%',
    hudZoneBadge: 'TTT · 115%',
    pullMultiplier: 1.15,
    description: 'Shortcut [5]: Team Time Trial — pulls taken at 115% CP',
  },
] as const;

const GROUP_RIDE_ORDER_MAP = new Map<TeamOrder, GroupRideOrderMeta>(
  GROUP_RIDE_ORDER_OPTIONS.map((opt) => [opt.order, opt])
);

const GROUP_RIDE_SHORTCUT_MAP = new Map<string, TeamOrder>(
  GROUP_RIDE_ORDER_OPTIONS.map((opt) => [opt.shortcut, opt.order])
);

export function getGroupRideOrderMeta(order?: TeamOrder): GroupRideOrderMeta {
  return (
    GROUP_RIDE_ORDER_MAP.get(order || GROUP_RIDE_DEFAULT_ORDER) ||
    GROUP_RIDE_ORDER_OPTIONS[0]
  );
}

export function getGroupRideOrderForShortcut(shortcut: string): TeamOrder | null {
  return GROUP_RIDE_SHORTCUT_MAP.get(shortcut) ?? null;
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

/**
 * Computes the mechanical wattage an AI training-ride teammate needs in Warmup / Cooldown mode
 * to smoothly match the human player's live speed while staying inside a comfortable paceline
 * envelope around the player's road position.
 */
export function computeGroupRideWarmupMatchWatts(params: {
  rider: Pick<
    RiderState,
    | 'speed'
    | 'distance'
    | 'weightKg'
    | 'bikeWeightKg'
    | 'currentGradient'
    | 'cdaBase'
    | 'draftBenefit'
    | 'criticalPower'
    | 'maxSprintPower'
    | 'isBonked'
  >;
  player: Pick<RiderState, 'speed' | 'distance' | 'power'>;
  groupSize?: number;
  posture?: AeroPosture;
}): number {
  const { rider, player, groupSize = 6, posture = 'hoods' } = params;

  if (rider.isBonked) {
    return Math.round(rider.criticalPower * 0.55);
  }

  // Comfortable envelope around the player:
  // - Up to maxLeadMeters ahead of the player so the paceline front stays naturally in front without riding away
  // - Up to 2.4m behind the player before applying gentle catch-up speed trim
  const maxLeadMeters = Math.min(18, Math.max(5.0, groupSize * 2.1));
  const gapAheadOfPlayer = rider.distance - player.distance; // positive = AI is ahead of player

  // If the player has stopped pedaling and slowed to a crawl, coast to 0W when not far behind them
  if (player.speed <= 1.85 && (player.power ?? 0) < 10 && gapAheadOfPlayer >= -2.5) {
    return 0;
  }

  let speedTrimMps = 0;
  if (gapAheadOfPlayer > maxLeadMeters) {
    // Ahead of comfortable group envelope: ease smoothly slower than player so group waits
    speedTrimMps = -Math.min(2.8, (gapAheadOfPlayer - maxLeadMeters) * 0.28);
  } else if (gapAheadOfPlayer < -2.4) {
    // Behind player (e.g. player surged ahead): smoothly close back onto player's speed/wheel
    speedTrimMps = Math.min(2.8, (-2.4 - gapAheadOfPlayer) * 0.25);
  }

  const desiredSpeedMps = Math.max(1.4, player.speed + speedTrimMps);
  const speedDelta = desiredSpeedMps - rider.speed;
  const kv = speedDelta < 0 ? 0.95 : 1.05;
  const desiredAccel = Math.max(-1.2, Math.min(1.15, speedDelta * kv));

  const totalMassKg = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
  const gradient = rider.currentGradient || 0;
  const effSpeed = Math.max(1.4, rider.speed);
  const effCda = calculateEffectiveCda(
    rider.cdaBase || 0.31,
    rider.draftBenefit || 0,
    posture
  );
  const aeroForce = calculateAeroForce(effCda, effSpeed);
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);
  const totalResistanceForce = aeroForce + rollingForce + gravityForce;

  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;
  const targetDriveForce = effectiveInertialMass * desiredAccel + totalResistanceForce;
  const rawWatts = (targetDriveForce * Math.max(0.65, effSpeed)) / DRIVETRAIN_EFFICIENCY;

  if (rawWatts <= 5) {
    return 0;
  }

  const maxCap = Math.min(
    rider.maxSprintPower > 0 ? rider.maxSprintPower : Infinity,
    Math.round(rider.criticalPower * 1.30)
  );
  return Math.max(0, Math.min(maxCap, Math.round(rawWatts)));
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

export interface GroupRideRegroupStatus {
  activeGroupCount: number;
  splitTimerSec: number;
  regroupActive: boolean;
  justActivated: boolean;
  justResolved: boolean;
}

/**
 * Tracks how long a group training ride has been split into >1 active group.
 * Once separate groups persist for > 30s, activates Regroup Mode (front group -> Z1,
 * trailing groups -> Z4) until all active riders reunite into a single group.
 */
export function updateGroupRideRegroupState(
  groups: PelotonGroup[],
  riders: RiderState[],
  dtSeconds: number
): GroupRideRegroupStatus {
  if (!isGroupRideField(riders)) {
    return {
      activeGroupCount: groups.length,
      splitTimerSec: 0,
      regroupActive: false,
      justActivated: false,
      justResolved: false,
    };
  }

  const riderById = new Map<string, RiderState>();
  for (let i = 0; i < riders.length; i++) {
    riderById.set(riders[i].id, riders[i]);
  }

  let activeGroupCount = 0;
  for (let i = 0; i < groups.length; i++) {
    const grp = groups[i];
    if (grp.riderIds.some((id) => {
      const r = riderById.get(id);
      return r && !r.hasFinished;
    })) {
      activeGroupCount++;
    }
  }

  const sampleRider = riders.find((r) => r.raceMode === 'group-ride') ?? riders[0];
  const prevSplitTimer = sampleRider?.groupRideSplitTimerSec ?? 0;
  const wasActive = Boolean(sampleRider?.groupRideRegroupActive);

  let nextSplitTimer = prevSplitTimer;
  let nextActive = wasActive;

  if (activeGroupCount > 1) {
    if (dtSeconds > 0) {
      nextSplitTimer = prevSplitTimer + dtSeconds;
    }
    if (nextSplitTimer > GROUP_RIDE_REGROUP_DELAY_SEC) {
      nextActive = true;
    }
  } else {
    nextSplitTimer = 0;
    nextActive = false;
  }

  for (let i = 0; i < riders.length; i++) {
    if (riders[i].raceMode === 'group-ride') {
      riders[i].groupRideSplitTimerSec = nextSplitTimer;
      riders[i].groupRideRegroupActive = nextActive;
    }
  }

  return {
    activeGroupCount,
    splitTimerSec: nextSplitTimer,
    regroupActive: nextActive,
    justActivated: !wasActive && nextActive,
    justResolved: wasActive && !nextActive,
  };
}

/**
 * Selects up to `maxTeammates` (default 8 companions) riders from the exact same team as `playerDef`
 * ordered by closest 5-minute compound rating to `playerRating`.
 */
export function selectClosestRatingTeammates(
  playerDef: ProRiderDefinition,
  roster: ReadonlyArray<ProRiderDefinition>,
  getRating: (pro: ProRiderDefinition) => number,
  maxTeammates: number = GROUP_RIDE_DEFAULT_COMPANIONS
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
