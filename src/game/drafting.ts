/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RiderState, PelotonGroup, TacticalRole, TeamOrder } from './types.ts';
import { getActiveRoute } from './track.ts';
import {
  calculateDraftFollowWattage,
  calculateAeroForce,
  calculateRollingResistanceForce,
  calculateGravityForce,
  calculateEffectiveCda,
  DRIVETRAIN_EFFICIENCY,
  BIKE_LENGTH,
} from './physics.ts';
import {
  advanceRaceCommentTime,
  tryClaimRaceComment,
  pickAndClaimRaceComment,
} from './commentCooldown.ts';

/**
 * Base distance (in meters) behind lead bike's rear tire to benefit from slipstream aerodynamic draft
 */
export const BASE_DRAFT_DISTANCE_METERS = 8.0;

/**
 * Maximum extended distance (in meters) behind lead bike's rear tire on fast downhills
 */
export const MAX_DRAFT_DISTANCE_METERS = 18.0;

/**
 * Maximum single-wheel draft benefit (32% drag reduction)
 */
export const MAX_SINGLE_WHEEL_DRAFT = 0.32;

/**
 * Maximum peloton / deep pack draft benefit (44% drag reduction)
 */
export const MAX_PACK_DRAFT = 0.44;

/**
 * Calculates dynamic maximum aerodynamic drafting distance (meters) based on rider speed and road gradient.
 * Base distance is 8.0 meters on climbs and flats, dynamically scaling up to 18.0 meters on high-speed descents.
 */
export function calculateMaxDraftDistance(speedMps: number, gradient: number = 0): number {
  let dist = BASE_DRAFT_DISTANCE_METERS;

  // Speed scaling: wake length stretches as speed increases (> 8.0 m/s or ~29 km/h)
  if (speedMps > 8.0) {
    dist += (speedMps - 8.0) * 0.55;
  }

  // Downhill scaling: negative road gradient lengthens the aerodynamic low-pressure cone
  if (gradient < -0.01) {
    dist += Math.abs(gradient) * 60; // e.g., -0.08 gradient adds +4.8m
  }

  return Math.min(18.0, Math.max(8.0, dist));
}

/**
 * Calculates dynamic group split threshold (meters) based on speed and road gradient.
 * Widens from 8.5 meters on climbs/flats up to 16.0 meters on fast descents.
 */
export function calculateGroupSplitThreshold(speedMps: number, gradient: number = 0): number {
  let threshold = 8.5;
  if (gradient < -0.015) {
    // Negative gradient: descents naturally require larger safety gaps at 60-80 km/h
    threshold += Math.min(7.5, Math.abs(gradient) * 85);
  } else if (speedMps > 12.0) {
    // High flat speeds (e.g. fast leadout sprint tempo)
    threshold += Math.min(4.0, (speedMps - 12.0) * 0.4);
  }
  return Math.min(16.0, Math.max(8.5, threshold));
}

/**
 * Wide lateral draft cone thresholds (in normalized road lane units, road spans ~[-0.85, +0.85]).
 * Intentionally generous so riders sliding sideways/up/back to avoid crowding in a big peloton
 * still hit full slipstream whenever they are close behind riders horizontally.
 */
export const FULL_DRAFT_LATERAL_CONE = 0.90;
export const MAX_DRAFT_LATERAL_CONE = 1.75;

/**
 * Calculates the drafting drag reduction (0.0 to 0.44) for a rider given all other riders on the road.
 * Accounts for 1.75m bicycle length: tire-to-tire clearance is (gap - BIKE_LENGTH).
 * Supports dynamic wake extension up to 18 meters on downhills and a wide lateral draft cone
 * across the road width so lateral dodging in a peloton stays in the slipstream.
 */
export function calculateRiderDraft(
  rider: RiderState,
  allRiders: RiderState[]
): { draftBenefit: number; draftingBehindId: string | null; nearbyPackCount: number } {
  // Only AI riders actively rotating off along the shoulder step out into open wind to drop back
  if (rider.pacelinePhase === 'rotating-off' && !rider.isTrainerControlled) {
    return { draftBenefit: 0.04, draftingBehindId: null, nearbyPackCount: 0 };
  }

  // Find riders who are ahead of this rider within horizontal drafting proximity
  let bestSingleDraft = 0;
  let draftingBehindId: string | null = null;
  let ridersAheadInSlipstream = 0;

  for (const other of allRiders) {
    if (other.id === rider.id || other.hasFinished) continue;

    const gap = other.distance - rider.distance; // Positive if 'other' is ahead
    const laneDiff = Math.abs((other.laneOffset || 0) - (rider.laneOffset || 0));

    // Wide lateral draft cone: full draft up to FULL_DRAFT_LATERAL_CONE, gentle taper across extreme road edges
    if (laneDiff > MAX_DRAFT_LATERAL_CONE) {
      continue;
    }

    // In close sprint/wheel-following battles, allow drafting even past a rotating-off rider within close range
    const isCloseWheelMatch =
      (rider.targetRole === 'attack' || !!rider.followTargetId) &&
      laneDiff <= FULL_DRAFT_LATERAL_CONE &&
      gap >= 0.5 &&
      gap <= 3.5;

    // Skip AI riders who are actively dropping back along the shoulder (unless matched closely)
    if (!isCloseWheelMatch && other.pacelinePhase === 'rotating-off' && !other.isTrainerControlled) {
      continue;
    }

    // Tire clearance behind other rider's rear wheel (0.10m = clear behind rear tire; -0.85m = 0.90m center gap echelon)
    const tireClearance = gap - BIKE_LENGTH;

    // Dynamic maximum draft distance based on leading wake speed & gradient
    const maxDraftDist = calculateMaxDraftDistance(
      Math.max(rider.speed, other.speed),
      Math.min(rider.currentGradient || 0, other.currentGradient || 0)
    );

    // Must be ahead (at least 0.90m center gap / staggered behind hips, or >= 0.10m tire clearance)
    // and within dynamic horizontal draft range (up to maxDraftDist behind rear wheel)
    const minCenterGapForEchelon = 0.90;
    const isBehindForDraft =
      (tireClearance >= 0.10 || (gap >= minCenterGapForEchelon && laneDiff >= 0.18)) &&
      tireClearance <= maxDraftDist;

    if (isBehindForDraft) {
      const lateralFactor =
        laneDiff <= FULL_DRAFT_LATERAL_CONE
          ? 1.0
          : 1.0 -
            0.35 *
              ((laneDiff - FULL_DRAFT_LATERAL_CONE) /
                (MAX_DRAFT_LATERAL_CONE - FULL_DRAFT_LATERAL_CONE));

      ridersAheadInSlipstream++;

      // Draft curve:
      // - Echelon / half-wheel overlap (0.90m center gap up to 0.10m tire clearance): smooth 55% -> 100% ramp
      // - Prime wheel lock (0.10m to 1.2m tire clearance): full MAX_SINGLE_WHEEL_DRAFT (32%)
      // - Extended wake: smooth taper with a gentle tail across the full horizontal distance
      let benefit = 0;
      if (tireClearance < 0.10) {
        const fullWheelGap = BIKE_LENGTH + 0.10; // 1.85m
        const echelonRatio = Math.max(
          0,
          Math.min(1, (gap - minCenterGapForEchelon) / (fullWheelGap - minCenterGapForEchelon))
        );
        benefit = MAX_SINGLE_WHEEL_DRAFT * (0.55 + 0.45 * echelonRatio);
      } else if (tireClearance <= 1.2) {
        benefit = MAX_SINGLE_WHEEL_DRAFT;
      } else {
        const ratio = (tireClearance - 1.2) / (maxDraftDist - 1.2);
        const falloff = Math.pow(Math.max(0, 1 - ratio), 1.15);
        // Soft 2% aerodynamic tail so the transition out of the pocket is gradual
        benefit = MAX_SINGLE_WHEEL_DRAFT * falloff + 0.02 * (1 - ratio);
      }

      benefit *= lateralFactor;

      if (benefit > bestSingleDraft) {
        bestSingleDraft = benefit;
        draftingBehindId = other.id;
      }
    }
  }

  // Pack effect: If surrounded by 2 or more riders ahead in a tight group, gain peloton wake bonus
  let finalDraft = bestSingleDraft;
  if (ridersAheadInSlipstream >= 2) {
    const packBonus = Math.min(0.12, (ridersAheadInSlipstream - 1) * 0.04);
    finalDraft = Math.min(MAX_PACK_DRAFT, bestSingleDraft + packBonus);
  }

  return {
    draftBenefit: finalDraft,
    draftingBehindId,
    nearbyPackCount: ridersAheadInSlipstream,
  };
}

/**
 * Partitions riders into discrete peloton groups based on distance gaps.
 * In road cycling, a gap > 8.5m on flat/climb (or > 16m on fast descents) constitutes a break in the group.
 * Reconciles pacelineState from previousGroups to preserve turn rotation continuity.
 */
export function partitionPelotonGroups(
  riders: RiderState[],
  previousGroupsOrThreshold?: PelotonGroup[] | number,
  splitThresholdMeters = 8.5
): PelotonGroup[] {
  let previousGroups: PelotonGroup[] = [];
  let explicitThreshold: number | undefined = undefined;

  if (Array.isArray(previousGroupsOrThreshold)) {
    previousGroups = previousGroupsOrThreshold;
  } else if (typeof previousGroupsOrThreshold === 'number') {
    explicitThreshold = previousGroupsOrThreshold;
  }

  if (splitThresholdMeters !== 8.5 && explicitThreshold === undefined) {
    explicitThreshold = splitThresholdMeters;
  }

  // Sort riders by distance descending (lead rider first)
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  if (sorted.length === 0) return [];

  const groups: PelotonGroup[] = [];
  let currentGroupRiders: RiderState[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gap = prev.distance - curr.distance;

    // Use explicit threshold if caller specified one; otherwise dynamically widen on descents up to 16.0m
    const effectiveThreshold =
      explicitThreshold !== undefined
        ? explicitThreshold
        : calculateGroupSplitThreshold(
            Math.max(prev.speed, curr.speed),
            Math.min(prev.currentGradient || 0, curr.currentGradient || 0)
          );

    if (gap > effectiveThreshold) {
      // Split into new group!
      groups.push(createGroupFromRiders(currentGroupRiders, groups.length, previousGroups));
      currentGroupRiders = [curr];
    } else {
      currentGroupRiders.push(curr);
    }
  }

  if (currentGroupRiders.length > 0) {
    groups.push(createGroupFromRiders(currentGroupRiders, groups.length, previousGroups));
  }

  // Calculate gaps between consecutive groups
  for (let g = 1; g < groups.length; g++) {
    const groupAhead = groups[g - 1];
    const thisGroup = groups[g];
    const gapMeters = groupAhead.leadDistance - thisGroup.leadDistance;
    const avgSpd = Math.max(1, thisGroup.avgSpeed);
    thisGroup.gapToNextAheadMeters = gapMeters;
    thisGroup.gapToNextAheadSeconds = gapMeters / avgSpd;
  }

  return groups;
}

function createGroupFromRiders(
  riders: RiderState[],
  groupIndex: number,
  previousGroups: PelotonGroup[]
): PelotonGroup {
  const leader = riders[0];
  const avgSpeed = riders.reduce((acc, r) => acc + r.speed, 0) / riders.length;
  const currentRiderIds = riders.map((r) => r.id);

  let name = 'Main Peloton';
  if (groupIndex === 0 && riders.length <= 4) {
    name = riders.length === 1 ? 'Solo Breakaway' : `Breakaway (${riders.length} riders)`;
  } else if (groupIndex === 1 && riders.length <= 5) {
    name = `Chase Group (${riders.length})`;
  } else if (groupIndex >= 2) {
    name = `Gruppetto #${groupIndex} (${riders.length})`;
  } else if (riders.length >= 6) {
    name = `Peloton (${riders.length} riders)`;
  }

  // Find best matching previous group to carry over paceline rotation and harmony state
  let matchedPacelineState = undefined;
  let carriedHarmony = 100;
  let carriedPullerRatio = 1.0;
  let carriedDrainProtection = 0;
  if (previousGroups && previousGroups.length > 0) {
    let bestOverlap = 0;
    let bestPrevGroup: PelotonGroup | undefined;
    for (const prev of previousGroups) {
      const overlap = prev.riderIds.filter((id) => currentRiderIds.includes(id)).length;
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestPrevGroup = prev;
      }
    }
    if (bestPrevGroup && bestOverlap >= 2) {
      // Check if group composition changed significantly (e.g. breakaway split from peloton):
      // Calculate fraction of current group that was in previous, and fraction of previous that is in current
      const currRatio = bestOverlap / currentRiderIds.length;
      const prevRatio = bestOverlap / bestPrevGroup.riderIds.length;
      const isSignificantChange = currRatio < 0.65 || prevRatio < 0.65;

      if (!isSignificantChange) {
        // Stable group: preserve paceline rotation and established harmony state
        if (bestPrevGroup.pacelineState) {
          matchedPacelineState = { ...bestPrevGroup.pacelineState };
        }
        if (bestPrevGroup.harmony !== undefined) {
          carriedHarmony = bestPrevGroup.harmony;
        }
        if (bestPrevGroup.pullerRatio !== undefined) {
          carriedPullerRatio = bestPrevGroup.pullerRatio;
        }
        if (bestPrevGroup.drainProtectionTimer !== undefined && bestPrevGroup.drainProtectionTimer > 0) {
          carriedDrainProtection = bestPrevGroup.drainProtectionTimer;
        }
      } else {
        // Significant split or fresh breakaway: reset to 100 harmony!
        carriedHarmony = 100;
        carriedPullerRatio = 1.0;
      }
    }
  }

  return {
    id: `group-${groupIndex}`,
    name,
    riderIds: currentRiderIds,
    leaderId: leader.id,
    avgSpeed,
    leadDistance: leader.distance,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    pacelineState: matchedPacelineState,
    harmony: carriedHarmony,
    pullerRatio: carriedPullerRatio,
    drainProtectionTimer: carriedDrainProtection > 0 ? carriedDrainProtection : undefined,
  };
}

/**
 * Returns true when a group represents a multi-team peloton (>= 8 riders with >= 2 teams in 'team' mode).
 * Used to apply authentic pro peloton order (controlling teams, no courtesy pulls, no harmony panic)
 * while preserving full rotation and harmony dynamics inside small breakaways and non-team modes.
 */
export function isTeamPelotonGroup(groupRiders: RiderState[]): boolean {
  if (groupRiders.length < 8) return false;
  const teamRiders = groupRiders.filter((r) => r.raceMode === 'team' && Boolean(r.team));
  if (teamRiders.length < 6) return false;
  const uniqueTeams = new Set(teamRiders.map((r) => r.team));
  return uniqueTeams.size >= 2;
}

/**
 * Returns true when an early-race (< 50%) breakaway group ahead contains only GC-distant (>= 120s behind)
 * non-player domestiques in a modest break (<= 5 riders, < 1200m gap). Controlling peloton teams
 * maintain calm tempo rather than ramping to full chase speed.
 */
export function isLowThreatEarlyBreakawayGroup(
  frontGroup: PelotonGroup | undefined,
  behindGroup: PelotonGroup,
  allRiders: RiderState[]
): boolean {
  if (!frontGroup || frontGroup.riderIds.length === 0 || frontGroup.riderIds.length > 5) return false;
  const totalDistMeters = Math.max(1000, (getActiveRoute()?.totalDistanceKm || 48.5) * 1000);
  const frontProgress = frontGroup.leadDistance / totalDistMeters;
  if (frontProgress >= 0.50) return false;

  const gap = frontGroup.leadDistance - behindGroup.leadDistance;
  if (gap <= 20 || gap >= 1200) return false;

  return frontGroup.riderIds.every((id) => {
    const r = allRiders.find((x) => x.id === id);
    return Boolean(r && r.teamRole === 'domestique' && !r.isPlayer && (r.gcTimeGapSeconds ?? 0) >= 120);
  });
}

/**
 * Elects 1–2 interested AI controlling teams to set steady tempo on the front of a multi-team peloton.
 * Teams with a rider already up the road in an earlier breakaway group sit on and do not pull behind.
 */
export function getControllingTeamsForGroup(
  group: PelotonGroup,
  allRiders: RiderState[],
  groups: PelotonGroup[] = []
): string[] {
  const groupRiders = allRiders.filter((r) => group.riderIds.includes(r.id));
  if (!isTeamPelotonGroup(groupRiders)) return [];

  const myGroupIdx = groups.findIndex((g) => g.id === group.id);
  const gapAhead =
    myGroupIdx > 0 && groups[myGroupIdx - 1]
      ? groups[myGroupIdx - 1].leadDistance - group.leadDistance
      : 0;
  const isIgnorableEarlyBreak =
    myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(groups[myGroupIdx - 1], group, allRiders);
  const hasBreakawayAhead = myGroupIdx > 0 && gapAhead > 20 && !isIgnorableEarlyBreak;

  // Group AI candidates by team name (excluding player's managed squad, which follows playerTeamOrder directly)
  const teamBuckets = new Map<string, RiderState[]>();
  for (const r of groupRiders) {
    if (!r.team || r.isUserTeam || r.isPlayer) continue;
    const list = teamBuckets.get(r.team) || [];
    list.push(r);
    teamBuckets.set(r.team, list);
  }

  interface TeamScoreEntry {
    team: string;
    score: number;
  }

  const scored: TeamScoreEntry[] = [];
  for (const [teamName, members] of teamBuckets.entries()) {
    const eligiblePacers = members.filter(
      (r) =>
        r.teamRole === 'domestique' &&
        !r.isBonked &&
        ((r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0) >= 0.20)
    );
    if (eligiblePacers.length === 0) continue;

    // Never pull behind if a teammate is already in a breakaway group up the road
    const hasTeammateUpRoad =
      myGroupIdx > 0 &&
      allRiders.some((other) => {
        if (other.team !== teamName || other.hasFinished) return false;
        const gIdx = groups.findIndex((g) => g.riderIds.includes(other.id));
        return gIdx !== -1 && gIdx < myGroupIdx && other.distance - group.leadDistance > 15;
      });
    if (hasTeammateUpRoad) continue;

    let score = 0;
    const bestLeader = members
      .filter((r) => r.teamRole === 'leader' || r.teamRole === 'secondary-leader' || r.teamRole === 'third-leader')
      .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];

    if (members.some((r) => r.gcRank === 1)) score += 50;
    else if (members.some((r) => (r.gcRank ?? 99) <= 3)) score += 25;

    if (members.some((r) => r.sprintRank === 1)) score += 35;
    if (members.some((r) => r.stageJob === 'protect-gc')) score += 18;
    if (members.some((r) => r.stageJob === 'earn-sprint-points' || r.stageJob === 'protect-sprint' || r.teamTarget === 'sprint')) {
      score += 22;
    }
    if (hasBreakawayAhead && members.some((r) => r.stageJob === 'win-stage' || r.stageJob === 'gain-gc' || r.teamTarget === 'gc')) {
      score += 24;
    }

    // Hysteresis: team already doing steady pulls keeps control unless overtaken by higher race priority
    if (eligiblePacers.some((r) => r.targetRole === 'pull')) {
      score += 12;
    }

    if (bestLeader?.rating) {
      score += (bestLeader.rating - 30) * 0.5;
    }

    scored.push({ team: teamName, score });
  }

  scored.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team));
  const wantCount = hasBreakawayAhead ? 2 : 1;
  return scored.slice(0, wantCount).map((e) => e.team);
}

/**
 * Selects the specific AI domestiques (1–2 per controlling team) responsible for setting front tempo
 * in a multi-team peloton, prioritizing non-marking / non-L1-protector riders first.
 */
export function getDesignatedControllingPacerIdsForGroup(
  group: PelotonGroup,
  allRiders: RiderState[],
  groups: PelotonGroup[] = []
): Set<string> {
  const controllingTeams = getControllingTeamsForGroup(group, allRiders, groups);
  const pacerIds = new Set<string>();
  if (controllingTeams.length === 0) return pacerIds;

  const groupRiders = allRiders.filter((r) => group.riderIds.includes(r.id));
  const myGroupIdx = groups.findIndex((g) => g.id === group.id);
  const isIgnorableEarlyBreak =
    myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(groups[myGroupIdx - 1], group, allRiders);
  const hasBreakawayAhead =
    myGroupIdx > 0 &&
    groups[myGroupIdx - 1] &&
    groups[myGroupIdx - 1].leadDistance - group.leadDistance > 20 &&
    !isIgnorableEarlyBreak;

  const perTeamLimit = controllingTeams.length === 1 ? 2 : hasBreakawayAhead ? 2 : 1;

  const jobPriority = (r: RiderState): number => {
    const job = r.stageJob;
    if (!job || job === 'go-for-win' || job === 'breakaway') return 0;
    if (job === 'protect-third') return 1;
    if (job === 'protect-secondary') return 2;
    if (job === 'protect-leader') return 3;
    return 99; // mark-gc / mark-kom do not pull on the front
  };

  for (const teamName of controllingTeams) {
    const teamDoms = groupRiders
      .filter((r) => {
        if (r.team !== teamName || r.isUserTeam || r.isPlayer || r.teamRole !== 'domestique' || r.isBonked) {
          return false;
        }
        const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
        if (wRatio < 0.20) return false;
        return jobPriority(r) < 90;
      })
      .sort((a, b) => {
        const pDiff = jobPriority(a) - jobPriority(b);
        if (pDiff !== 0) return pDiff;
        const aPull = a.targetRole === 'pull' ? 1 : 0;
        const bPull = b.targetRole === 'pull' ? 1 : 0;
        if (aPull !== bPull) return bPull - aPull; // Hysteresis: keep current puller
        return b.wPrimeBal - a.wPrimeBal || a.bib - b.bib;
      });

    // Never pull L1's only dedicated protector off L1 if there are no other pacers unless chasing a breakaway and 2+ riders exist
    const nonPrimaryProtectors = teamDoms.filter((r) => r.stageJob !== 'protect-leader');
    const pool = nonPrimaryProtectors.length > 0 ? nonPrimaryProtectors : teamDoms.slice(1);
    const chosen = pool.slice(0, perTeamLimit);
    for (const c of chosen) {
      pacerIds.add(c.id);
    }
  }

  return pacerIds;
}

/**
 * Updates the explicit turn order, pull timer, lane positions, and group cooperation harmony for all peloton pacelines.
 * Enforces dynamic pull cadence (4s small breaks, 6s medium, 8s large peloton), 2.0s Z1 drop-backs,
 * lateral lane swing out to road shoulder, and group harmony metric.
 */
export function updateGroupPacelines(
  groups: PelotonGroup[],
  allRiders: RiderState[],
  dtSeconds: number,
  playerTeamOrder?: TeamOrder
): void {
  advanceRaceCommentTime(allRiders, dtSeconds);
  const focusedPlayer = allRiders.find((r) => r.isPlayer && !r.hasFinished);
  for (const group of groups) {
    if (group.chatterCooldown && group.chatterCooldown > 0) {
      group.chatterCooldown = Math.max(0, group.chatterCooldown - dtSeconds);
    }
    const groupRiders = allRiders.filter((r) => group.riderIds.includes(r.id));
    if (groupRiders.length < 2) {
      // Solo rider or empty group: reset paceline state
      for (const r of groupRiders) {
        if (r.targetRole === 'attack' || r.targetRole === 'chase') continue;
        r.pacelinePhase = 'solo';
        r.pacelineLaneTarget = 0.0;
        r.harmony = 100;
      }
      group.pacelineState = undefined;
      group.harmony = 100;
      group.pullerRatio = 1.0;
      continue;
    }

    // Group Cooperation & Harmony Metric:
    // Pullers are those with targetRole === 'pull'
    const pullers = groupRiders.filter((r) => r.targetRole === 'pull');
    const pullerRatio = groupRiders.length > 0 ? pullers.length / groupRiders.length : 1.0;
    group.pullerRatio = pullerRatio;

    if (group.harmony === undefined) {
      group.harmony = 100;
    }

    // Advance drain protection timer if active (e.g. 10s immunity after attack)
    if (group.drainProtectionTimer && group.drainProtectionTimer > 0) {
      group.drainProtectionTimer = Math.max(0, group.drainProtectionTimer - dtSeconds);
    }

    const isLargeTeamPeloton = isTeamPelotonGroup(groupRiders);
    const isAllSitIn = pullers.length === 0;

    if (isAllSitIn) {
      // All riders in group are sitting in: unified alignment, harmony recharges fast (+3.0 pts/sec)
      group.harmony = Math.min(100, group.harmony + 3.0 * dtSeconds);
    } else if (isLargeTeamPeloton) {
      // Multi-team pro pelotons operate calmly with 1-2 controlling squads pacing;
      // having most riders sit in around their leaders does not cause harmony panic.
      group.harmony = Math.min(100, group.harmony + 1.5 * dtSeconds);
    } else if (pullerRatio >= 0.80) {
      // If >= 80% taking pulls, harmony fills up slowly (+0.5 pts/sec)
      group.harmony = Math.min(100, group.harmony + 0.5 * dtSeconds);
    } else if (group.drainProtectionTimer && group.drainProtectionTimer > 0) {
      // Drain protection immunity active: harmony does not drain
    } else {
      // If < 80% and unprotected, drains at half rate: drainRate = (0.80 - pullerRatio) * 2.5
      const drainRate = (0.80 - pullerRatio) * 2.5;
      group.harmony = Math.max(0, group.harmony - drainRate * dtSeconds);
    }

    // Assign harmony to riders in this group:
    // - If isAllSitIn: all riders synchronize to group harmony as it rebuilds
    // - In mixed groups: Sit-in riders are content (100), while pullers experience group harmony strain
    for (const r of groupRiders) {
      if (isAllSitIn || isLargeTeamPeloton) {
        r.harmony = group.harmony;
      } else if (r.targetRole === 'draft' || r.targetRole === 'recover') {
        r.harmony = 100;
      } else {
        r.harmony = group.harmony;
      }
    }

    // Exclude riders whose tactical lane/phase is governed by breakaways, chases,
    // squad team orders ('Lead Out', 'Sit In' escorts), recovery drops, or 5-min manual holds
    // so 60Hz paceline rotation never clobbers their lane targets or phases.
    // Note: Team Order 'Pace' ('work') intentionally participates in group paceline rotation
    // so user domestiques share turns on the front alongside AI Pace teams!
    const isSquadOrderManagedDom = (r: RiderState): boolean => {
      if (
        r.isTrainerControlled ||
        r.targetRole === 'attack' ||
        r.targetRole === 'chase' ||
        r.targetRole === 'recover' ||
        r.isPullOrderRecovering ||
        r.isRecoveringWPrime ||
        (!r.isPlayer && ((r.manualOrderTimer ?? 0) > 0 || r.controlMode === 'manual'))
      ) {
        return true;
      }
      if (
        playerTeamOrder &&
        (playerTeamOrder === 'chase' || playerTeamOrder === 'sit-in') &&
        focusedPlayer &&
        focusedPlayer.team &&
        group.riderIds.includes(focusedPlayer.id) &&
        r.raceMode === 'team' &&
        r.team === focusedPlayer.team &&
        r.teamRole === 'domestique' &&
        !r.isPlayer
      ) {
        return true;
      }
      // Fallback protection when callers invoke updateGroupPacelines without playerTeamOrder:
      // never strip active escort or passing-train domestiques of their offset lane target.
      if (
        !r.isPlayer &&
        r.isUserTeam &&
        r.teamRole === 'domestique' &&
        ((r.stageJob?.startsWith('protect-') && Math.abs(r.pacelineLaneTarget ?? 0) >= 0.20) ||
          (r.pacelinePhase === 'pulling' && (r.pacelineLaneTarget ?? 0) <= -0.22))
      ) {
        return true;
      }
      return false;
    };

    const isLeaderAnchoredBehindPullingDom = (r: RiderState): boolean =>
      r.targetRole === 'draft' && getActiveTeamPullingDomsInGroup(r, groupRiders).length > 0;

    const isExcludedFromPacelineRotation = (r: RiderState): boolean =>
      isSquadOrderManagedDom(r) || isLeaderAnchoredBehindPullingDom(r);

    const basePacelineRiders = groupRiders.filter((r) => !isExcludedFromPacelineRotation(r));
    const activeWorkPullers = basePacelineRiders.filter((r) => r.targetRole === 'pull');
    const pacelineRiders =
      isLargeTeamPeloton && activeWorkPullers.length > 0
        ? activeWorkPullers
        : basePacelineRiders;

    // If fewer than 2 riders in rotation, keep active puller steady on front without shoulder swings
    if (pacelineRiders.length < 2) {
      for (const r of groupRiders) {
        if (isSquadOrderManagedDom(r)) {
          continue;
        }
        if (isLeaderAnchoredBehindPullingDom(r)) {
          r.pacelinePhase = 'following';
          r.rotatingTimer = 0;
          continue;
        }
        if (isLargeTeamPeloton && activeWorkPullers.length > 0) {
          r.pacelinePhase = r.targetRole === 'pull' ? 'pulling' : 'following';
          if (r.targetRole === 'pull') {
            r.pacelineLaneTarget =
              r.distance < group.leadDistance - 2.5
                ? pickClearLaneOffset(r, [-0.38, -0.62, -0.82], groupRiders)
                : canSafelyMergeToCenter(r, groupRiders)
                ? 0.0
                : (r.pacelineLaneTarget ?? 0.0);
          } else if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTarget = 0.0;
          }
        } else {
          r.pacelinePhase = r.id === group.leaderId ? 'pulling' : 'following';
          if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTarget = 0.0;
          }
        }
      }
      group.pacelineState = undefined;
      continue;
    }

    // Dynamic standard pull cadence for Rotate & Pull / Pace riders:
    // Small breakaways (<=4 riders): 30.0s
    // Medium groups (5-8 riders): 45.0s
    // Large peloton (9+ riders): 30.0s when multiple Pace workers share turns, else 60.0s
    const groupSize = group.riderIds.length;
    const dynamicStandardPullDuration =
      groupSize <= 4
        ? 30.0
        : groupSize <= 8
        ? 45.0
        : isLargeTeamPeloton && activeWorkPullers.length >= 2
        ? 30.0
        : 60.0;

    const getPullDurationForRider = (rider: RiderState): number => {
      if (rider.isBonked) return 1.5;
      if (isAllSitIn) {
        return 30.0; // 30-second Zone 3 tempo turns when all riders are sitting in
      }
      if (!isLargeTeamPeloton && (rider.targetRole === 'draft' || rider.targetRole === 'recover')) {
        return 5.0; // 5-second courtesy pull for sit-in riders in small mixed groups
      }
      return dynamicStandardPullDuration;
    };

    // In-line riders: paceline members not currently rotating off along shoulder
    const inLineRiders = pacelineRiders.filter((r) => r.pacelinePhase !== 'rotating-off');
    const sortedInLine = [...inLineRiders].sort((a, b) => b.distance - a.distance);

    if (sortedInLine.length === 0) {
      // Fallback if all happened to be rotating off: foremost rider takes front
      const foremost = [...pacelineRiders].sort((a, b) => b.distance - a.distance)[0];
      foremost.pacelinePhase = 'pulling';
      sortedInLine.push(foremost);
    }

    let pState = group.pacelineState;

    if (!pState) {
      // Initialize paceline queue sorted by distance descending (front rider first)
      const leadRider = sortedInLine[0];
      pState = {
        queue: sortedInLine.map((r) => r.id),
        activePullerId: leadRider.id,
        phase: 'pulling',
        phaseTimer: 0,
        pullDuration: getPullDurationForRider(leadRider),
        dropDuration: 0,
      };
      group.pacelineState = pState;
    } else {
      // Reconcile active puller:
      // If current active puller is no longer in sortedInLine (e.g. dropped out or left),
      // the foremost in-line rider immediately takes front
      const activeId = pState.activePullerId;
      if (!sortedInLine.some((r) => r.id === activeId)) {
        const leadRider = sortedInLine[0];
        pState.activePullerId = leadRider.id;
        pState.phaseTimer = 0;
        pState.pullDuration = getPullDurationForRider(leadRider);
      }
    }

    // Advance paceline phase timer for active front puller
    pState.phaseTimer += dtSeconds;

    let newlyRotatedId: string | null = null;
    if (pState.phaseTimer >= pState.pullDuration) {
      const currentPullerId = pState.activePullerId;
      const finishedPuller = groupRiders.find((r) => r.id === currentPullerId);
      const remainingInLine = sortedInLine.filter((r) => r.id !== currentPullerId);

      // In large team pelotons — or when a team domestique is anchoring a group with their sit-in leader behind
      // and no other working puller is ready to relieve cleanly — keep the puller on the front instead of rotating off.
      // Under 'work' (Pace), user domestiques rotate turns freely with any other Pace rider in the line.
      const keepAnchoredInLargePack =
        isLargeTeamPeloton &&
        ((playerTeamOrder !== 'work' && finishedPuller?.isUserTeam && finishedPuller.targetRole === 'pull') ||
          !remainingInLine.some((r) => r.targetRole === 'pull'));

      const keepTeamDomAnchored = Boolean(
        finishedPuller &&
          finishedPuller.raceMode === 'team' &&
          finishedPuller.team &&
          finishedPuller.teamRole === 'domestique' &&
          finishedPuller.targetRole === 'pull' &&
          groupRiders.some(
            (m) =>
              m.id !== finishedPuller.id &&
              m.team === finishedPuller.team &&
              m.targetRole === 'draft' &&
              isProtectedTeamLeaderRole(m) &&
              !m.hasFinished
          ) &&
          !remainingInLine.some((r) => r.targetRole === 'pull')
      );

      if (keepAnchoredInLargePack || keepTeamDomAnchored) {
        pState.phaseTimer = 0;
      } else {
        // Active puller's turn is complete: swing off to the shoulder!
        newlyRotatedId = currentPullerId;
        if (finishedPuller) {
          finishedPuller.pacelinePhase = 'rotating-off';
          finishedPuller.rotatingTimer = 0;
          finishedPuller.pacelineLaneTarget = pickClearLaneOffset(
            finishedPuller,
            [0.70, 0.55, 0.42],
            groupRiders
          );
          if (tryClaimRaceComment(allRiders, 'Rotating off!')) {
            finishedPuller.recentSpeech = 'Rotating off!';
            finishedPuller.recentSpeechTimer = 2.5;
          }
          finishedPuller.statusEmoji = '↩️';
          finishedPuller.statusEmojiTimer = 2.5;
        }

        // IRL paceline turn rule:
        // It's your turn when you are second in line and the rider in front swings off!
        if (remainingInLine.length > 0) {
          const nextPuller = remainingInLine[0];
          pState.activePullerId = nextPuller.id;
          pState.phaseTimer = 0;
          pState.pullDuration = getPullDurationForRider(nextPuller);

          const isSitIn = nextPuller.targetRole === 'draft' || nextPuller.targetRole === 'recover';
          if (isAllSitIn) {
            if (tryClaimRaceComment(allRiders, 'Rolling through in Z3!')) {
              nextPuller.recentSpeech = 'Rolling through in Z3!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            nextPuller.statusEmoji = '🚴';
            nextPuller.statusEmojiTimer = 2.0;
          } else if (isSitIn) {
            if (tryClaimRaceComment(allRiders, 'Taking 5s pull!')) {
              nextPuller.recentSpeech = 'Taking 5s pull!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            nextPuller.statusEmoji = '⚡';
            nextPuller.statusEmojiTimer = 2.0;
          } else {
            if (tryClaimRaceComment(allRiders, 'Pulling front!')) {
              nextPuller.recentSpeech = 'Pulling front!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            nextPuller.statusEmoji = '🚴';
            nextPuller.statusEmojiTimer = 2.0;
          }
        }
      }
    }

    // Update queue to reflect actual physical order on the road:
    // In-line riders ordered by distance descending, followed by rotating-off riders
    const activeInLine = pacelineRiders.filter((r) => r.pacelinePhase !== 'rotating-off');
    const sortedActiveInLine = [...activeInLine].sort((a, b) => b.distance - a.distance);
    const activeDropping = pacelineRiders.filter((r) => r.pacelinePhase === 'rotating-off');
    const sortedActiveDropping = [...activeDropping].sort((a, b) => b.distance - a.distance);
    pState.queue = [
      ...sortedActiveInLine.map((r) => r.id),
      ...sortedActiveDropping.map((r) => r.id),
    ];

    // Speed-based drop and slotting for any rider rotating off along the shoulder:
    // Dropping riders cruise at 2 km/h slower than the group average speed.
    // Slotting Rules:
    // 1. Rotate & Pull riders: Drop back past the last rider in the group who has Rotate & Pull
    //    toggled on, OR the last rider overall in the group, whichever comes first in drop-back order.
    //    The dropper must physically clear behind the target's rear wheel (dropper.distance <= targetRider.distance - BIKE_LENGTH)
    //    before slotting into line. This guarantees they go behind ALL Rotate & Pull riders and ahead of sit-in riders.
    // 2. Sit-In riders: After their courtesy pull, drop all the way to the back (tail) of the group.
    const inLineForDrop = groupRiders.filter(
      (r) => r.pacelinePhase !== 'rotating-off' && r.targetRole !== 'attack' && r.targetRole !== 'chase'
    );
    const sortedInLineForDrop = [...inLineForDrop].sort((a, b) => b.distance - a.distance);

    const targetDropSpeed = Math.max(5.0, group.avgSpeed - (2.0 / 3.6)); // 2 km/h slower (0.556 m/s)

    for (const r of groupRiders) {
      if (r.pacelinePhase === 'rotating-off') {
        if (r.id === newlyRotatedId) {
          // Just completed turn and swung to clearest shoulder on this tick; begins drop-back
          r.pacelineLaneTarget = pickClearLaneOffset(r, [0.70, 0.55, 0.42], groupRiders);
          continue;
        }

        r.rotatingTimer = (r.rotatingTimer || 0) + dtSeconds;

        // Speed-based regulation: govern dropping speed to group.avgSpeed - 2.0 km/h
        if (r.speed > targetDropSpeed) {
          r.speed = Math.max(targetDropSpeed, r.speed - 1.2 * dtSeconds);
        } else if (r.speed < targetDropSpeed - 0.5) {
          r.speed = Math.min(targetDropSpeed, r.speed + 1.2 * dtSeconds);
        }

        // Other in-line riders behind whom this dropper can slot
        const otherInLine = sortedInLineForDrop.filter((o) => o.id !== r.id);
        const hasDroppedBehindFront = otherInLine.length > 0 && r.distance <= otherInLine[0].distance - 1.0;
        const tailRider = otherInLine.length > 0 ? otherInLine[otherInLine.length - 1] : null;

        const isSitIn = r.targetRole === 'draft' || r.targetRole === 'recover';

        let targetRider: RiderState | null = null;
        let isBehindWorkingRotation = false;

        if (isSitIn) {
          // Sit-in riders drop all the way to the back of the entire group after courtesy pull
          targetRider = tailRider;
        } else {
          // Rotate & Pull riders: drop past the last rider in the group who has Rotate & Pull toggled on
          // OR the last rider overall in the group, whichever comes first in drop-back order.
          // Check all working pullers in the group (excluding this dropper)
          const workingPullers = groupRiders.filter((o) => o.id !== r.id && o.targetRole === 'pull');
          const lastWorkingRider = workingPullers.length > 0
            ? [...workingPullers].sort((a, b) => a.distance - b.distance)[0] // lowest distance = rearmost working rider
            : null;

          if (lastWorkingRider) {
            targetRider = lastWorkingRider;
            isBehindWorkingRotation = targetRider.id !== tailRider?.id;
          } else {
            targetRider = tailRider;
          }
        }

        // Clearance condition: Immediately once front wheel clears their rear wheel!
        // Dropper's front wheel is at r.distance + BIKE_LENGTH / 2.
        // Target's rear wheel is at targetRider.distance - BIKE_LENGTH / 2.
        // Front wheel clears rear wheel when: r.distance <= targetRider.distance - BIKE_LENGTH
        const isAtOrPastTarget = targetRider && r.distance <= targetRider.distance - BIKE_LENGTH;
        const timedOut = (r.rotatingTimer || 0) >= 15.0;

        if ((hasDroppedBehindFront && isAtOrPastTarget) || timedOut) {
          r.pacelinePhase = 'following';
          r.rotatingTimer = 0;
          if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTarget = 0.0;
          }

          if (isSitIn) {
            // Quiet slot into pack tail without banner/speech bubble
            r.recentSpeech = null;
            r.recentSpeechTimer = 0;
            r.statusEmoji = '🚴';
            r.statusEmojiTimer = 1.2;
          } else if (isBehindWorkingRotation) {
            if (tryClaimRaceComment(allRiders, 'Slotted behind rotation!')) {
              r.recentSpeech = 'Slotted behind rotation!';
              r.recentSpeechTimer = 1.8;
            }
            r.statusEmoji = '🚴';
            r.statusEmojiTimer = 1.8;
          } else {
            // Quiet slot onto tail without banner
            r.recentSpeech = null;
            r.recentSpeechTimer = 0;
            r.statusEmoji = '🚴';
            r.statusEmojiTimer = 1.2;
          }
        } else {
          r.pacelineLaneTarget = pickClearLaneOffset(r, [0.70, 0.55, 0.42], groupRiders);
        }
      }
    }

    // Ensure active puller and other in-line followers have correct phases & lanes
    const activePullerId = pState.activePullerId;
    for (const r of groupRiders) {
      if (isSquadOrderManagedDom(r)) {
        continue;
      }
      if (isLeaderAnchoredBehindPullingDom(r)) {
        r.pacelinePhase = 'following';
        r.rotatingTimer = 0;
        continue;
      }
      if (r.id === activePullerId && (!isLargeTeamPeloton || r.targetRole === 'pull' || isAllSitIn)) {
        r.pacelinePhase = 'pulling';
        if (canSafelyMergeToCenter(r, groupRiders)) {
          r.pacelineLaneTarget = 0.0;
        }
      } else if (r.pacelinePhase !== 'rotating-off') {
        r.pacelinePhase = 'following';
        // Preserve active half-wheel cushion if closing on a wheel right ahead; otherwise re-center safely
        const holdingHalfWheelCushion =
          Math.abs(r.pacelineLaneTarget ?? 0) >= 0.18 &&
          Math.abs(r.pacelineLaneTarget ?? 0) <= 0.42 &&
          groupRiders.some(
            (o) =>
              o.id !== r.id &&
              !o.hasFinished &&
              o.distance > r.distance &&
              o.distance - r.distance <= 3.1 &&
              Math.abs((o.laneOffset ?? 0) - (r.laneOffset ?? 0)) < 0.34
          );
        if (!holdingHalfWheelCushion && canSafelyMergeToCenter(r, groupRiders)) {
          r.pacelineLaneTarget = 0.0;
        }
      }
    }
  }
}

export function isProtectedTeamLeaderRole(
  rider: Pick<RiderState, 'isPlayer' | 'teamRole'>
): boolean {
  return Boolean(
    rider.isPlayer ||
      rider.teamRole === 'leader' ||
      rider.teamRole === 'secondary-leader' ||
      rider.teamRole === 'third-leader'
  );
}

export function getActiveTeamPullingDomsInGroup(
  leader: RiderState,
  groupRiders: RiderState[]
): RiderState[] {
  if (leader.raceMode !== 'team' || !leader.team || !isProtectedTeamLeaderRole(leader)) {
    return [];
  }
  return groupRiders.filter(
    (m) =>
      m.id !== leader.id &&
      m.team === leader.team &&
      m.teamRole === 'domestique' &&
      !m.hasFinished &&
      !m.isBonked &&
      (m.targetRole === 'pull' || m.pacelinePhase === 'pulling')
  );
}

/**
 * Regulates front-puller wattage so domestiques and group pacesetters remain aware of the
 * speed of the riders behind them (and their protected/focused team leader), preventing a strong
 * puller from accelerating clear off the front and splitting/dropping their own group or leader.
 */
export function calculateRegulatedPullWattage(params: {
  rider: RiderState;
  basePullWatts: number;
  myGroup: PelotonGroup | undefined;
  myGroupRiders: RiderState[];
  allRiders: RiderState[];
  minPullFloorRatio?: number;
}): { targetWatts: number; cappedByGroupSpeed: boolean; desiredPullSpeedMps: number } {
  const { rider, basePullWatts, myGroupRiders, minPullFloorRatio = 0.52 } = params;
  if (myGroupRiders.length < 2) {
    return {
      targetWatts: basePullWatts,
      cappedByGroupSpeed: false,
      desiredPullSpeedMps: rider.speed || 10.0,
    };
  }

  const healthyFollowers = myGroupRiders
    .filter(
      (o) =>
        o.id !== rider.id &&
        !o.hasFinished &&
        !o.isBonked &&
        o.pacelinePhase !== 'rotating-off' &&
        o.targetRole !== 'recover' &&
        !o.isPullOrderRecovering &&
        o.distance <= rider.distance + 0.5
    )
    .sort((a, b) => b.distance - a.distance);

  if (healthyFollowers.length === 0) {
    return {
      targetWatts: basePullWatts,
      cappedByGroupSpeed: false,
      desiredPullSpeedMps: rider.speed || 10.0,
    };
  }

  const nearestFollower = healthyFollowers[0];
  const gapToNearestFollower = Math.max(0, rider.distance - nearestFollower.distance);
  const frontFollowers = healthyFollowers.slice(0, Math.min(5, healthyFollowers.length));
  const frontFollowersAvgSpeed =
    frontFollowers.reduce((acc, f) => acc + f.speed, 0) / frontFollowers.length;

  // Check if this puller is a team domestique pacing for an anchor leader in the group
  const teamLeadersInGroup =
    rider.raceMode === 'team' && rider.team && rider.teamRole === 'domestique'
      ? myGroupRiders.filter(
          (m) =>
            m.id !== rider.id &&
            m.team === rider.team &&
            isProtectedTeamLeaderRole(m) &&
            !m.hasFinished &&
            !m.isBonked &&
            m.distance <= rider.distance + 0.5
        )
      : [];
  const anchorLeader = [...teamLeadersInGroup].sort((a, b) => {
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
    if ((a.teamRole === 'leader') !== (b.teamRole === 'leader')) {
      return a.teamRole === 'leader' ? -1 : 1;
    }
    return b.distance - a.distance;
  })[0];

  const gapAheadOfLeader = anchorLeader ? Math.max(0, rider.distance - anchorLeader.distance) : 0;

  let referenceSpeedMps = frontFollowersAvgSpeed;
  if (anchorLeader) {
    referenceSpeedMps =
      gapAheadOfLeader > 5.5
        ? frontFollowersAvgSpeed * 0.40 + anchorLeader.speed * 0.60
        : frontFollowersAvgSpeed * 0.65 + anchorLeader.speed * 0.35;
  }

  let allowedSpeedMargin = 0.42;
  if (gapToNearestFollower > 5.4 || (anchorLeader && gapAheadOfLeader > 8.2)) {
    allowedSpeedMargin = -0.25;
  } else if (gapToNearestFollower > 3.6 || (anchorLeader && gapAheadOfLeader > 6.2)) {
    allowedSpeedMargin = 0.0;
  }

  const desiredPullSpeedMps = Math.max(4.0, referenceSpeedMps + allowedSpeedMargin);

  const physicsCap = calculateDraftFollowWattage({
    followerSpeedMps: rider.speed || desiredPullSpeedMps,
    leaderSpeedMps: desiredPullSpeedMps,
    gapMeters: BIKE_LENGTH + 0.65,
    targetGapMeters: BIKE_LENGTH + 0.65,
    isPackDraftMode: false,
    totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
    gradient: rider.currentGradient || 0,
    cdaBase: rider.cdaBase || 0.31,
    draftReduction: rider.draftBenefit || 0,
    posture: rider.posture || 'drops',
    criticalPower: rider.criticalPower || 300,
    wPrimeBal: rider.wPrimeBal ?? 15000,
    isBonked: !!rider.isBonked,
  });

  const isDescent = (rider.currentGradient || 0) < -0.015;
  const easingRatio =
    rider.speed > desiredPullSpeedMps + 0.35 || gapToNearestFollower > 5.0 || gapAheadOfLeader > 7.8
      ? Math.min(minPullFloorRatio, 0.48)
      : minPullFloorRatio;
  const floorWatts = isDescent ? 0 : Math.round((rider.criticalPower || 300) * easingRatio);
  const regulatedCapWatts = Math.max(floorWatts, physicsCap.targetWatts);

  if (regulatedCapWatts < basePullWatts) {
    return {
      targetWatts: regulatedCapWatts,
      cappedByGroupSpeed: true,
      desiredPullSpeedMps,
    };
  }
  return {
    targetWatts: basePullWatts,
    cappedByGroupSpeed: false,
    desiredPullSpeedMps,
  };
}

function getActiveGroupPaceMps(
  myGroup: PelotonGroup | undefined,
  myGroupRiders: RiderState[],
  fallbackSpeed: number
): number {
  if (!myGroup || myGroupRiders.length === 0) return fallbackSpeed;
  const activePeers = myGroupRiders.filter(
    (r) =>
      !r.hasFinished &&
      r.pacelinePhase !== 'rotating-off' &&
      r.targetRole !== 'recover' &&
      !r.isPullOrderRecovering &&
      !r.isBonked
  );
  const pool = activePeers.length > 0 ? activePeers : myGroupRiders;
  const avg = pool.reduce((acc, r) => acc + r.speed, 0) / pool.length;
  // Blend gently toward foremost active pace-setters so a few lagging tails don't depress group awareness
  const sortedFront = [...pool].sort((a, b) => b.distance - a.distance).slice(0, Math.min(4, pool.length));
  const frontAvg = sortedFront.reduce((acc, r) => acc + r.speed, 0) / sortedFront.length;
  return avg * 0.60 + frontAvg * 0.40;
}

function isSlowOrDroppingPackObstacle(
  candidate: RiderState,
  groupPaceMps: number,
  myGroup: PelotonGroup | undefined,
  ridersAhead: RiderState[]
): boolean {
  if (
    candidate.pacelinePhase === 'rotating-off' ||
    candidate.targetRole === 'recover' ||
    candidate.isPullOrderRecovering ||
    candidate.isBonked
  ) {
    return true;
  }
  if (myGroup && myGroup.riderIds.length >= 3 && candidate.speed < groupPaceMps - 0.35) {
    // Only treat as a passable obstacle if active group traffic ahead is maintaining group speed
    return ridersAhead.some(
      (a) =>
        a.id !== candidate.id &&
        myGroup.riderIds.includes(a.id) &&
        !a.isBonked &&
        a.targetRole !== 'recover' &&
        !a.isPullOrderRecovering &&
        a.pacelinePhase !== 'rotating-off' &&
        a.speed >= groupPaceMps - 0.20
    );
  }
  return false;
}

/**
 * Calculates the exact dynamic wattage needed to execute a Tactical Role (Sit in, Rotate & Pull, Chase, Attack)
 * using group-speed awareness in packs, explicit Follow Wheel lock when targeted, and kinetic-damped chases.
 */
export function calculateTacticalWattage(
  rider: RiderState,
  role: TacticalRole,
  allRiders: RiderState[],
  groups: PelotonGroup[]
): { calculatedWatts: number; statusText: string; tetheredRiderName?: string } {
  // If bonked, legs are completely spent
  if (rider.isBonked) {
    return {
      calculatedWatts: Math.round(rider.criticalPower * 0.60),
      statusText: '💧 Bonked (Exhausted)',
    };
  }

  // Follow Wheel Lock (lead-out, attack-marking, or wheel-surfing across race)
  if (rider.followTargetId && role !== 'attack') {
    const followTarget = allRiders.find((r) => r.id === rider.followTargetId && !r.hasFinished);
    if (followTarget) {
      const gap = followTarget.distance - rider.distance;
      // If target dropped more than 80m behind or pulled > 100m ahead, release lock
      if (gap < -3.0 || gap > 100.0) {
        rider.followTargetId = null;
      } else {
        rider.pacelineLaneTarget = followTarget.laneOffset;
        const isTargetAttacking = followTarget.targetRole === 'attack' || ((followTarget.power || 0) > followTarget.criticalPower * 1.35);
        const isTargetChasing = followTarget.targetRole === 'chase';

        // Use physics-based wheel tracking so steady following saves energy in the draft
        const physicsFollow = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed || 10.0,
          leaderSpeedMps: followTarget.speed || 10.0,
          gapMeters: gap,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: rider.posture || 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.35, // ~2.1m center-to-center tight wheel follow
        });

        // Cap Follow Wheel effort at attack wattage maximum (~150% CP) instead of all-out sprint watts
        const attackMaxWatts = Math.round(
          Math.min(rider.maxSprintPower || rider.criticalPower * 1.50, rider.criticalPower * 1.50)
        );

        let desiredWatts = physicsFollow.targetWatts;
        if (isTargetAttacking && gap > 2.2) {
          // Surge up to attack cap to bridge onto an accelerating attacker
          const gapUrgency = Math.min(1.0, (gap - 2.2) / 12.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (1.20 + 0.30 * gapUrgency)));
        } else if (isTargetChasing && gap > 2.2) {
          const gapUrgency = Math.min(1.0, (gap - 2.2) / 15.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (1.10 + 0.25 * gapUrgency)));
        } else if (gap > 3.5) {
          // Moderate tempo close if gap opened passively
          const gapUrgency = Math.min(1.0, (gap - 3.5) / 20.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (0.98 + 0.32 * gapUrgency)));
        }

        const clampedWatts = Math.round(
          Math.max(rider.criticalPower * 0.35, Math.min(attackMaxWatts, desiredWatts))
        );
        const statusPrefix = isTargetAttacking
          ? '⚡ Following Attack:'
          : isTargetChasing
          ? '🎯 Following Chase:'
          : '🎯 Following';
        return {
          calculatedWatts: clampedWatts,
          statusText: `${statusPrefix} ${followTarget.name}`,
          tetheredRiderName: followTarget.name,
        };
      }
    } else {
      rider.followTargetId = null;
    }
  }

  // Find riders ahead of this rider, sorted by proximity (closest ahead first)
  const ridersAhead = allRiders
    .filter((r) => r.id !== rider.id && r.distance > rider.distance)
    .sort((a, b) => a.distance - b.distance);

  const immediateLeader = ridersAhead[0] || null;
  const myGroup = groups.find((g) => g.riderIds.includes(rider.id));
  const isGroupLeader = myGroup ? myGroup.leaderId === rider.id : false;

  const myGroupRiders = myGroup ? allRiders.filter((r) => myGroup.riderIds.includes(r.id)) : [];
  const isLargeTeamPeloton = myGroupRiders.length >= 2 && isTeamPelotonGroup(myGroupRiders);
  const myGroupIdx = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : -1;
  const groupPaceMps = getActiveGroupPaceMps(myGroup, myGroupRiders, rider.speed || 10.0);

  switch (role) {
    case 'draft': {
      const teamPullingDomsInGroup = getActiveTeamPullingDomsInGroup(rider, myGroupRiders);
      const hasPullingDomTeammate = teamPullingDomsInGroup.length > 0;
      const teamPullingDomsAhead = teamPullingDomsInGroup
        .filter((m) => m.distance - rider.distance >= 0.35)
        .sort((a, b) => a.distance - b.distance);
      const preferredPullingDom = teamPullingDomsAhead[0];

      // If designated front puller in paceline (skipped for large multi-team pelotons with active pacers,
      // and skipped whenever a protected leader already has a same-team domestique pulling in the group)
      if (
        !hasPullingDomTeammate &&
        myGroup &&
        myGroup.pacelineState &&
        myGroup.pacelineState.activePullerId === rider.id &&
        rider.pacelinePhase === 'pulling'
      ) {
        const isAllSitIn = !myGroupRiders.some((r) => r.targetRole === 'pull');
        const timeLeft = Math.max(0, myGroup.pacelineState.pullDuration - myGroup.pacelineState.phaseTimer);

        if (isAllSitIn) {
          // All-sit-in group: steady Zone 3 tempo pull (~80% CP in large team pelotons, 88% in smaller groups)
          const sitInTempo = isLargeTeamPeloton ? 0.80 : 0.88;
          const pullWatts = Math.round(rider.criticalPower * sitInTempo);
          return {
            calculatedWatts: pullWatts,
            statusText: `🚴 Group Tempo Pull (Z3 Steady, ${timeLeft.toFixed(1)}s left in turn)`,
          };
        } else if (!isLargeTeamPeloton) {
          // Small/medium mixed group: 5s courtesy pull at CP before swinging off
          const pullWatts = Math.round(rider.criticalPower * 1.00);
          return {
            calculatedWatts: pullWatts,
            statusText: `⚡ Courtesy Pull (5s roll-through, ${timeLeft.toFixed(1)}s left)`,
          };
        }
      }

      // If rotating off along shoulder after courtesy pull
      if (!hasPullingDomTeammate && rider.pacelinePhase === 'rotating-off') {
        const groupSpeed = myGroup ? myGroup.avgSpeed : rider.speed;
        const targetDropSpeed = Math.max(5.0, groupSpeed - (2.0 / 3.6));
        const effCda = calculateEffectiveCda(rider.cdaBase || 0.31, 0.04, 'hoods');
        const aeroForce = calculateAeroForce(effCda, targetDropSpeed, 0, 200);
        const totalMass = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
        const rollingForce = calculateRollingResistanceForce(totalMass, rider.currentGradient || 0);
        const gravityForce = calculateGravityForce(totalMass, rider.currentGradient || 0);
        const dropWatts = Math.max(50, Math.round(((aeroForce + rollingForce + gravityForce) * targetDropSpeed) / DRIVETRAIN_EFFICIENCY));
        const dropKph = Math.round(targetDropSpeed * 3.6 * 10) / 10;
        return {
          calculatedWatts: dropWatts,
          statusText: `↩️ Dropping at -2km/h (${dropKph} km/h)`,
        };
      }

      // SIT IN / DRAFT: Maintain group speed inside the aerodynamic slipstream pocket rather than locking onto
      // a single stalling rider ahead (ignoring rotating-off, recovering, bonked, or dropping obstacles when pack ahead moves cleanly).
      // When a protected leader has a pulling domestique ahead in the group, prioritize sticking to their wheel/train!
      const healthyAhead = ridersAhead.filter(
        (r) => !isSlowOrDroppingPackObstacle(r, groupPaceMps, myGroup, ridersAhead)
      );
      const sameCorridorAhead = healthyAhead.filter(
        (r) => Math.abs(r.laneOffset - rider.laneOffset) < 0.34
      );
      const adjacentClearAhead = healthyAhead.filter(
        (r) =>
          Math.abs(r.laneOffset) < 0.45 &&
          r.distance - rider.distance >= 2.15
      );
      const stickingToPullingDom = Boolean(preferredPullingDom);
      const wheelToDraft =
        preferredPullingDom ||
        sameCorridorAhead[0] ||
        adjacentClearAhead[0] ||
        healthyAhead.find((r) => r.distance - rider.distance >= 2.15) ||
        healthyAhead[0] ||
        (ridersAhead.some((r) => r.distance - rider.distance >= 2.15) ? immediateLeader : undefined);

      if (!wheelToDraft) {
        // Nobody clearly ahead in corridor: if pulling domestiques are beside/just behind moving up, stay calm so they slot front
        const calmRatio = hasPullingDomTeammate ? 0.68 : 0.72;
        return {
          calculatedWatts: Math.round(rider.criticalPower * calmRatio),
          statusText: hasPullingDomTeammate
            ? 'Waiting for teammate pull'
            : 'No wheel ahead (Cruising)',
        };
      }

      const gap = wheelToDraft.distance - rider.distance;
      const clusterSource = healthyAhead.length > 0 ? healthyAhead : ridersAhead;
      const aheadCluster = clusterSource.filter(
        (r) => r.distance >= wheelToDraft.distance && r.distance - wheelToDraft.distance <= 8.0
      );
      const leaderAvgSpeedMps =
        aheadCluster.length > 0
          ? aheadCluster.reduce((acc, r) => acc + r.speed, 0) / aheadCluster.length
          : wheelToDraft.speed;

      const isPackMode = !stickingToPullingDom && Boolean(myGroup && myGroup.riderIds.length >= 2);
      const followResult = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed,
        leaderSpeedMps: stickingToPullingDom
          ? wheelToDraft.speed * 0.85 + groupPaceMps * 0.15
          : wheelToDraft.speed,
        leaderAvgSpeedMps,
        groupAvgSpeedMps: isPackMode ? groupPaceMps : leaderAvgSpeedMps,
        isPackDraftMode: isPackMode,
        gapMeters: gap,
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.31,
        draftReduction: rider.draftBenefit || 0,
        posture: rider.posture || 'hoods',
        criticalPower: rider.criticalPower || 300,
        wPrimeBal: rider.wPrimeBal ?? 15000,
        isBonked: !!rider.isBonked,
        targetGapMeters: stickingToPullingDom ? BIKE_LENGTH + 0.45 : BIKE_LENGTH + 0.65,
      });

      const wheelIsAttacking =
        wheelToDraft.targetRole === 'attack' ||
        (wheelToDraft.power || 0) > wheelToDraft.criticalPower * 1.35;
      const isTrailingGroupPace = rider.speed < groupPaceMps - 0.30;
      const inPackDraftCap = wheelIsAttacking
        ? Math.round(rider.criticalPower * 1.32)
        : stickingToPullingDom
        ? Math.round(
            rider.criticalPower *
              (gap > 5.0 ? 1.22 : gap > 3.0 ? 1.14 : 1.04)
          )
        : Math.round(
            rider.criticalPower *
              (gap > 5.0 ? 1.24 : gap > 3.2 || isTrailingGroupPace ? 1.15 : 0.96)
          );
      const regulatedDraftWatts =
        myGroup && myGroup.riderIds.length >= 2
          ? Math.min(followResult.targetWatts, inPackDraftCap)
          : followResult.targetWatts;

      const leaderShortName = wheelToDraft.name ? wheelToDraft.name.split(' ')[0] : (wheelToDraft.id || 'Leader');
      let statusDesc = `Drafting #${wheelToDraft.bib ?? ''} ${leaderShortName} (${gap.toFixed(1)}m gap)`;
      if (followResult.status === 'freewheeling') {
        statusDesc = `Coasting behind #${wheelToDraft.bib ?? ''} (${gap.toFixed(1)}m)`;
      } else if (followResult.status === 'braking') {
        statusDesc = `Soft-braking behind #${wheelToDraft.bib ?? ''}`;
      } else if (followResult.status === 'surging') {
        statusDesc = `Closing wheel on #${wheelToDraft.bib ?? ''} (${gap.toFixed(1)}m)`;
      }

      return {
        calculatedWatts: regulatedDraftWatts,
        statusText: statusDesc,
        tetheredRiderName: wheelToDraft.name || wheelToDraft.id,
      };
    }

    case 'pull': {
      // ROTATE & PULL: Take turns at front in paceline queue, or hold wheel
      if (myGroup && myGroup.pacelineState && myGroup.pacelineState.queue.includes(rider.id)) {
        const pState = myGroup.pacelineState;

        if (rider.pacelinePhase === 'pulling') {
          const isIgnorableEarlyBreak =
            myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(groups[myGroupIdx - 1], myGroup, allRiders);
          const hasBreakawayAhead =
            myGroupIdx > 0 &&
            groups[myGroupIdx - 1] &&
            groups[myGroupIdx - 1].leadDistance - rider.distance > 18 &&
            !isIgnorableEarlyBreak;
          // In large team pelotons, controlling trains hold smooth sustainable tempo (~81% Z3 calm, 97% chasing a break)
          // rather than burning W' or snapping the tail from km 0; regulate against group & leader speed so nobody drops off.
          const pullMultiplier = isLargeTeamPeloton ? (hasBreakawayAhead ? 0.97 : 0.81) : 1.03;
          const basePullWatts = Math.round(rider.criticalPower * pullMultiplier);
          const regulated = calculateRegulatedPullWattage({
            rider,
            basePullWatts,
            myGroup,
            myGroupRiders,
            allRiders,
            minPullFloorRatio: isLargeTeamPeloton ? 0.52 : 0.56,
          });
          const pullWatts = regulated.targetWatts;
          const timeLeft = Math.max(0, pState.pullDuration - pState.phaseTimer);
          const zoneLabel = isLargeTeamPeloton ? (hasBreakawayAhead ? 'Controlled Chase' : 'Steady Tempo') : 'in Z4';
          return {
            calculatedWatts: pullWatts,
            statusText: `🚴 Pulling Front ${zoneLabel} (${timeLeft.toFixed(1)}s left in turn)`,
          };
        } else if (rider.pacelinePhase === 'rotating-off') {
          // Speed-based drop: cruise at 2 km/h slower than group average speed
          const groupSpeed = myGroup ? myGroup.avgSpeed : rider.speed;
          const targetDropSpeed = Math.max(5.0, groupSpeed - (2.0 / 3.6));
          const effCda = calculateEffectiveCda(rider.cdaBase || 0.31, 0.04, 'hoods');
          const aeroForce = calculateAeroForce(effCda, targetDropSpeed, 0, 200);
          const totalMass = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
          const rollingForce = calculateRollingResistanceForce(totalMass, rider.currentGradient || 0);
          const gravityForce = calculateGravityForce(totalMass, rider.currentGradient || 0);
          const dropWatts = Math.max(50, Math.round(((aeroForce + rollingForce + gravityForce) * targetDropSpeed) / DRIVETRAIN_EFFICIENCY));
          const dropKph = Math.round(targetDropSpeed * 3.6 * 10) / 10;
          return {
            calculatedWatts: dropWatts,
            statusText: `↩️ Dropping at -2km/h (${dropKph} km/h)`,
          };
        } else {
          // Following in paceline queue, maintaining group pace inside draft envelope while bypassing stalling obstacles
          const healthyAhead = ridersAhead.filter(
            (r) => !isSlowOrDroppingPackObstacle(r, groupPaceMps, myGroup, ridersAhead)
          );
          const sameCorridorAhead = healthyAhead.filter(
            (r) => Math.abs(r.laneOffset - rider.laneOffset) < 0.34
          );
          const adjacentClearAhead = healthyAhead.filter(
            (r) =>
              Math.abs(r.laneOffset) < 0.45 &&
              r.distance - rider.distance >= 2.15
          );
          const wheelToDraft =
            sameCorridorAhead[0] ||
            adjacentClearAhead[0] ||
            healthyAhead[0] ||
            immediateLeader;
          const queueIdx = pState.queue.indexOf(rider.id);
          const turnMsg = queueIdx === 1 ? 'Next to pull!' : `${queueIdx} turns away`;

          if (!wheelToDraft) {
            return {
              calculatedWatts: Math.round(rider.criticalPower * 0.85),
              statusText: `Paceline (#${queueIdx + 1} in queue)`,
            };
          }

          const gap = wheelToDraft.distance - rider.distance;
          const clusterSource = healthyAhead.length > 0 ? healthyAhead : ridersAhead;
          const aheadCluster = clusterSource.filter(
            (r) => r.distance >= wheelToDraft.distance && r.distance - wheelToDraft.distance <= 8.0
          );
          const leaderAvgSpeedMps =
            aheadCluster.length > 0
              ? aheadCluster.reduce((acc, r) => acc + r.speed, 0) / aheadCluster.length
              : wheelToDraft.speed;

          const isPackMode = Boolean(myGroup && myGroup.riderIds.length >= 2);
          const followResult = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed,
            leaderSpeedMps: wheelToDraft.speed,
            leaderAvgSpeedMps,
            groupAvgSpeedMps: isPackMode ? groupPaceMps : leaderAvgSpeedMps,
            isPackDraftMode: isPackMode,
            gapMeters: gap,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: rider.posture || 'hoods',
            criticalPower: rider.criticalPower || 300,
            wPrimeBal: rider.wPrimeBal ?? 15000,
            isBonked: !!rider.isBonked,
            targetGapMeters: BIKE_LENGTH + 0.65,
          });

          const wheelIsAttacking =
            wheelToDraft.targetRole === 'attack' ||
            (wheelToDraft.power || 0) > wheelToDraft.criticalPower * 1.35;
          const isTrailingGroupPace = rider.speed < groupPaceMps - 0.30;
          const inPackPullFollowCap = wheelIsAttacking
            ? Math.round(rider.criticalPower * 1.32)
            : Math.round(
                rider.criticalPower *
                  (gap > 5.0 ? 1.24 : gap > 3.2 || isTrailingGroupPace ? 1.15 : 0.96)
              );
          const regulatedFollowWatts =
            myGroup && myGroup.riderIds.length >= 2
              ? Math.min(followResult.targetWatts, inPackPullFollowCap)
              : followResult.targetWatts;

          return {
            calculatedWatts: regulatedFollowWatts,
            statusText: `Paceline Wheel #${wheelToDraft.bib} (${turnMsg})`,
            tetheredRiderName: wheelToDraft.name,
          };
        }
      }

      // Fallback if solo or group rotation not active
      if (isGroupLeader || !immediateLeader || (myGroup && myGroup.riderIds.length === 1)) {
        const basePullWatts = Math.round(rider.criticalPower * 1.02);
        const regulated = calculateRegulatedPullWattage({
          rider,
          basePullWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: 0.56,
        });
        return {
          calculatedWatts: regulated.targetWatts,
          statusText: '🚴 Front Pull (Solo/Break)',
        };
      } else {
        const gap = immediateLeader.distance - rider.distance;
        const isPackMode = Boolean(myGroup && myGroup.riderIds.length >= 2);
        const followResult = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: immediateLeader.speed,
          leaderAvgSpeedMps: isPackMode ? groupPaceMps : immediateLeader.speed,
          groupAvgSpeedMps: isPackMode ? groupPaceMps : immediateLeader.speed,
          isPackDraftMode: isPackMode,
          gapMeters: gap,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: rider.posture || 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.65,
        });

        const cappedFallbackWatts = isPackMode
          ? Math.min(followResult.targetWatts, Math.round(rider.criticalPower * (gap > 4.5 ? 1.18 : 0.98)))
          : followResult.targetWatts;

        return {
          calculatedWatts: cappedFallbackWatts,
          statusText: `Following #${immediateLeader.bib} ${immediateLeader.name.split(' ')[0]} (${gap.toFixed(1)}m)`,
          tetheredRiderName: immediateLeader.name,
        };
      }
    }

    case 'chase': {
      // CHASE NEXT GROUP: High TT bridge across open road, tapering closing speed cleanly
      // onto the target group's tail so riders tuck into the draft without blasting past the front.
      const myGroupIdxNow = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : -1;
      const targetGroup = myGroupIdxNow > 0 ? groups[myGroupIdxNow - 1] : groups[0];

      if (myGroupIdxNow === 0 || !targetGroup || targetGroup.id === myGroup?.id) {
        const activeAttackerAhead = ridersAhead.find(
          (r) => (!r.team || r.team !== rider.team) && (r.targetRole === 'attack' || (r.power || 0) > r.criticalPower * 1.35)
        );
        if (activeAttackerAhead) {
          const attGap = activeAttackerAhead.distance - rider.distance;
          const closingExcess = rider.speed - activeAttackerAhead.speed;
          if (attGap <= 8.0 && closingExcess > 0.45) {
            const matchEval = calculateDraftFollowWattage({
              followerSpeedMps: rider.speed,
              leaderSpeedMps: activeAttackerAhead.speed,
              gapMeters: Math.max(2.05, attGap),
              totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
              gradient: rider.currentGradient || 0,
              cdaBase: rider.cdaBase || 0.31,
              draftReduction: rider.draftBenefit || 0,
              posture: 'drops',
              criticalPower: rider.criticalPower || 300,
              wPrimeBal: rider.wPrimeBal ?? 15000,
              isBonked: !!rider.isBonked,
              targetGapMeters: BIKE_LENGTH + 0.5,
            });
            return {
              calculatedWatts: Math.min(matchEval.targetWatts, Math.round(rider.criticalPower * 1.15)),
              statusText: `🎯 Latching onto ${activeAttackerAhead.name.split(' ')[0]} (${Math.round(attGap)}m)`,
            };
          }
          return {
            calculatedWatts: Math.round(rider.criticalPower * 1.28),
            statusText: `🎯 Chasing ${activeAttackerAhead.name.split(' ')[0]} (${Math.round(attGap)}m gap)`,
          };
        }
        return {
          calculatedWatts: Math.round(rider.criticalPower * 1.05),
          statusText: 'Leading road (Holding pace)',
        };
      }

      const targetGroupRiders = allRiders.filter(
        (r) => targetGroup.riderIds.includes(r.id) && !r.hasFinished
      );
      const healthyTargetRiders = targetGroupRiders.filter(
        (r) => !r.isBonked && r.targetRole !== 'recover' && r.pacelinePhase !== 'rotating-off'
      );
      const refTargetRiders = healthyTargetRiders.length > 0 ? healthyTargetRiders : targetGroupRiders;
      const tailRider = [...refTargetRiders].sort((a, b) => a.distance - b.distance)[0] || immediateLeader;
      const gapToTail = tailRider ? tailRider.distance - rider.distance : targetGroup.leadDistance - rider.distance;
      const targetSpeedMps =
        refTargetRiders.length > 0
          ? getActiveGroupPaceMps(targetGroup, refTargetRiders, targetGroup.avgSpeed || rider.speed)
          : (targetGroup.avgSpeed || rider.speed);
      const closingExcess = rider.speed - targetSpeedMps;

      if (gapToTail <= 4.0 && tailRider && closingExcess <= 0.45) {
        const dockDraft = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: tailRider.speed,
          leaderAvgSpeedMps: targetSpeedMps,
          groupAvgSpeedMps: targetSpeedMps,
          isPackDraftMode: true,
          gapMeters: Math.max(2.1, gapToTail),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.75,
        });
        return {
          calculatedWatts: dockDraft.targetWatts,
          statusText: `🎯 Bridged! Drafting on ${targetGroup.name}`,
        };
      }

      const fullChaseWatts = Math.round(rider.criticalPower * 1.32);
      // Dynamic deceleration envelope based on closing excess kinetic speed so chasers
      // match target group speed smoothly before arriving at the back wheel.
      const approachZoneMeters = Math.max(12.0, closingExcess > 0 ? closingExcess * 8.0 + 4.0 : 8.0);
      if (gapToTail <= approachZoneMeters) {
        const gapFrac = Math.max(0, Math.min(1, (gapToTail - 2.5) / Math.max(1, approachZoneMeters - 2.5)));
        const desiredApproachSpeed = targetSpeedMps + gapFrac * 1.4;
        const matchFollow = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: desiredApproachSpeed,
          leaderAvgSpeedMps: targetSpeedMps,
          groupAvgSpeedMps: targetSpeedMps,
          isPackDraftMode: false,
          gapMeters: Math.max(2.05, gapToTail),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.85,
        });

        let taperedWatts: number;
        if (closingExcess > 0.85 && gapToTail <= 12.0) {
          // Carrying significant excess momentum right behind the tail: freewheel/coast to avoid overshoot
          taperedWatts = 0;
        } else if (rider.speed > desiredApproachSpeed + 0.15) {
          taperedWatts = Math.min(matchFollow.targetWatts, Math.round(rider.criticalPower * 0.90));
        } else {
          taperedWatts = Math.round(
            matchFollow.targetWatts + (fullChaseWatts - matchFollow.targetWatts) * (gapFrac * 0.75)
          );
        }

        return {
          calculatedWatts: Math.max(0, Math.min(fullChaseWatts, taperedWatts)),
          statusText: `🎯 Easing onto ${targetGroup.name} (${Math.max(0, Math.round(gapToTail))}m)`,
        };
      }

      // All-out maximum time-trial effort across open road gap
      return {
        calculatedWatts: fullChaseWatts,
        statusText: `🎯 Full TT Chase! (${Math.round(gapToTail)}m gap to ${targetGroup.name})`,
      };
    }

    case 'attack': {
      // ATTACK: Break away out of slipstream at ~150% CP
      const attackWatts = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.50));
      return {
        calculatedWatts: attackWatts,
        statusText: '⚡ All-Out Attack! Breaking away!',
      };
    }

    case 'super-tuck': {
      return {
        calculatedWatts: 140,
        statusText: '🚀 Super-Tuck Aero Descent',
      };
    }

    default:
      return {
        calculatedWatts: Math.round(rider.criticalPower * 0.82),
        statusText: 'Cruising',
      };
  }
}

export const YELL_TO_PULL_COOLDOWN_SECONDS = 45 * 60; // 45 simulated minutes (2700s)

/**
 * Checks whether a candidate lateral lane has any longitudinally overlapping rider nearby.
 * Includes tie-breaking reservation against riders further ahead (or lower bib) already
 * targeting that lane so two teammates do not simultaneously steer into the exact same rail.
 */
export function isLaneOccupied(
  rider: RiderState,
  candidateLane: number,
  nearbyRiders: RiderState[],
  behindClearance: number = 2.15,
  aheadClearance: number = 2.45,
  laneHalfWidth: number = 0.22
): boolean {
  for (const other of nearbyRiders) {
    if (other.id === rider.id || other.hasFinished) continue;
    const dDist = other.distance - rider.distance;
    if (dDist < -behindClearance || dDist > aheadClearance) continue;

    const otherLane = other.laneOffset ?? 0;
    if (Math.abs(otherLane - candidateLane) < laneHalfWidth) {
      return true;
    }

    const otherTarget = other.pacelineLaneTarget ?? otherLane;
    const otherHasPrecedence =
      other.distance > rider.distance + 0.05 ||
      (Math.abs(other.distance - rider.distance) <= 0.05 && other.bib < rider.bib);
    if (
      otherHasPrecedence &&
      Math.abs(otherTarget - candidateLane) < laneHalfWidth * 0.85 &&
      Math.abs(otherLane - candidateLane) < 0.45
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Selects the clearest open lane from an ordered list of preferred candidate offsets.
 * Applies hysteresis to retain the rider's current target lane if still clear, and if all
 * candidates are crowded, returns the lane with maximum clearance from overlapping traffic.
 */
export function pickClearLaneOffset(
  rider: RiderState,
  candidateLanes: number[],
  nearbyRiders: RiderState[],
  behindClearance: number = 2.15,
  aheadClearance: number = 2.45,
  laneHalfWidth: number = 0.22
): number {
  if (candidateLanes.length === 0) return 0.0;

  const currentTarget = rider.pacelineLaneTarget;
  if (currentTarget !== undefined) {
    const matchedCurrent = candidateLanes.find((c) => Math.abs(c - currentTarget) <= 0.05);
    if (
      matchedCurrent !== undefined &&
      !isLaneOccupied(rider, matchedCurrent, nearbyRiders, behindClearance, aheadClearance, laneHalfWidth)
    ) {
      return matchedCurrent;
    }
  }

  for (const candidate of candidateLanes) {
    if (!isLaneOccupied(rider, candidate, nearbyRiders, behindClearance, aheadClearance, laneHalfWidth)) {
      return candidate;
    }
  }

  // Fallback if every candidate lane has nearby traffic: pick the candidate with greatest clearance
  let bestCandidate = candidateLanes[0];
  let bestScore = -Infinity;
  for (const candidate of candidateLanes) {
    let minClearanceScore = Infinity;
    for (const other of nearbyRiders) {
      if (other.id === rider.id || other.hasFinished) continue;
      const dDist = Math.abs(other.distance - rider.distance);
      if (dDist > Math.max(behindClearance, aheadClearance) + 0.5) continue;
      const dLane = Math.abs((other.laneOffset ?? 0) - candidate);
      if (dLane < laneHalfWidth) {
        const combined = dDist + dLane * 4.0;
        if (combined < minClearanceScore) minClearanceScore = combined;
      }
    }
    if (minClearanceScore > bestScore) {
      bestScore = minClearanceScore;
      bestCandidate = candidate;
    }
  }
  return bestCandidate;
}

/**
 * Checks whether a rider currently riding in a lateral passing/drop lane can slide cleanly
 * back into the central drafting corridor (0.0) without overlapping side-by-side traffic.
 */
export function canSafelyMergeToCenter(
  rider: RiderState,
  nearbyRiders: RiderState[],
  centerHalfWidth: number = 0.22
): boolean {
  // Already in center corridor
  if (Math.abs(rider.laneOffset ?? 0) < centerHalfWidth) {
    return true;
  }
  for (const other of nearbyRiders) {
    if (other.id === rider.id || other.hasFinished) continue;
    if (Math.abs(other.laneOffset ?? 0) >= centerHalfWidth) continue;
    const dDist = other.distance - rider.distance;
    // Allow slotting behind a drafting wheel cleanly once >= 1.65m behind them, or ahead >= 1.85m
    if (dDist > -1.85 && dDist < 1.65) {
      return false;
    }
  }
  return true;
}

/**
 * Updates lateral lane steering for attacking/chasing riders, manual-power riders overtaking
 * slower traffic, and crowded tactical riders avoiding lateral collisions.
 * - Attackers and chasers pick a clear upper passing lane (preferring -0.65) until 10m clear off the front.
 * - Manual-wattage riders stay in the draft corridor (0.0) until closing within 2.5m of a slower
 *   in-line rider ahead, then swing into the clearest passing lane to pass before safely merging back.
 */
export function updateTacticalLanes(
  allRiders: RiderState[],
  groups: PelotonGroup[]
): void {
  for (const rider of allRiders) {
    const localPeers = allRiders.filter(
      (o) => o.id !== rider.id && !o.hasFinished && Math.abs(o.distance - rider.distance) <= 6.0
    );

    if (rider.targetRole === 'attack' || rider.targetRole === 'chase') {
      const myGroup = groups.find((g) => g.riderIds.includes(rider.id));
      let otherLeadDist = -Infinity;

      if (myGroup) {
        const others = allRiders.filter(
          (o) => o.id !== rider.id && myGroup.riderIds.includes(o.id)
        );
        // Measure gap relative to the in-line paceline/peloton front
        const pacelineOthers = others.filter(
          (o) => o.targetRole !== 'attack' && o.targetRole !== 'chase'
        );
        const refOthers = pacelineOthers.length > 0 ? pacelineOthers : others;

        if (refOthers.length > 0) {
          otherLeadDist = Math.max(...refOthers.map((o) => o.distance));
        }
      }

      if (otherLeadDist === -Infinity) {
        const nearby = allRiders.filter(
          (o) =>
            o.id !== rider.id &&
            o.targetRole !== 'attack' &&
            o.targetRole !== 'chase' &&
            o.distance <= rider.distance &&
            rider.distance - o.distance <= 35.0
        );
        if (nearby.length > 0) {
          otherLeadDist = Math.max(...nearby.map((o) => o.distance));
        }
      }

      const gapOffFront = otherLeadDist !== -Infinity ? rider.distance - otherLeadDist : 10.0;

      if (rider.targetRole === 'chase') {
        const myGroupIdx = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : 0;
        const targetGroupAhead = myGroupIdx > 0 ? groups[myGroupIdx - 1] : undefined;
        const tailAheadDist = targetGroupAhead
          ? Math.min(
              ...targetGroupAhead.riderIds
                .map((id) => allRiders.find((r) => r.id === id && !r.hasFinished))
                .filter((r): r is RiderState => !!r && r.targetRole !== 'recover' && r.pacelinePhase !== 'rotating-off')
                .map((r) => r.distance)
            )
          : Infinity;
        const gapToTargetTail = Number.isFinite(tailAheadDist) ? tailAheadDist - rider.distance : Infinity;
        const dockingOntoMultiGroup = Boolean(
          targetGroupAhead && targetGroupAhead.riderIds.length >= 2 && gapToTargetTail <= 14.0
        );
        const trailingInsideMyMultiGroup = Boolean(
          myGroup && myGroup.riderIds.length >= 2 && gapOffFront < -2.0
        );
        const closeSlowTrafficInLine = allRiders.some(
          (o) =>
            o.id !== rider.id &&
            o.targetRole !== 'chase' &&
            o.pacelinePhase !== 'rotating-off' &&
            Math.abs(o.laneOffset) < 0.35 &&
            o.distance >= rider.distance - 0.5 &&
            o.distance - rider.distance <= 3.8 &&
            (o.speed < rider.speed - 0.25 || o.targetRole === 'recover' || o.isBonked)
        );
        if (gapOffFront >= 10.0 || dockingOntoMultiGroup || (trailingInsideMyMultiGroup && !closeSlowTrafficInLine)) {
          if (canSafelyMergeToCenter(rider, localPeers)) {
            rider.pacelineLaneTarget = 0.0;
          }
        } else if (myGroupIdx > 0 && !closeSlowTrafficInLine) {
          // Stay tucked in the slipstream wake while bridging across open road to the group ahead
          if (canSafelyMergeToCenter(rider, localPeers)) {
            rider.pacelineLaneTarget = 0.0;
          }
        } else {
          rider.pacelineLaneTarget = pickClearLaneOffset(rider, [-0.65, -0.45, -0.78], localPeers);
        }
      } else if (gapOffFront >= 10.0) {
        // 10m clear off the front: re-center into primary draft line when clear
        if (canSafelyMergeToCenter(rider, localPeers)) {
          rider.pacelineLaneTarget = 0.0;
        }
      } else {
        // Making their move: swing into clearest upper passing lane
        rider.pacelineLaneTarget = pickClearLaneOffset(rider, [-0.65, -0.45, -0.78], localPeers);
      }
    } else if (
      rider.controlMode === 'manual' ||
      (rider.isTrainerControlled && !rider.followTargetId)
    ) {
      const isAlreadyPassing =
        rider.laneOffset <= -0.35 || (rider.pacelineLaneTarget ?? 0) <= -0.35;

      const shouldHoldPassOrStartPass = allRiders.some((other) => {
        if (other.id === rider.id || other.hasFinished) return false;
        if (other.pacelinePhase === 'rotating-off') return false;
        // Consider riders occupying the main / drafting corridor (outside the passing lanes)
        if (other.laneOffset <= -0.35 || other.laneOffset >= 0.45) return false;

        const gap = other.distance - rider.distance;
        const isCarryingMoreEffort =
          rider.speed > other.speed + 0.05 ||
          rider.power > other.power + 15 ||
          rider.targetPower > other.power + 20;

        if (!isCarryingMoreEffort) return false;

        // Trigger pass when closing within 2.5m ahead; keep passing until past them cleanly (-2.2m to +2.8m)
        if (!isAlreadyPassing) {
          return gap > 0 && gap <= 2.5;
        }
        return gap >= -2.2 && gap <= 2.8;
      });

      if (shouldHoldPassOrStartPass) {
        rider.pacelineLaneTarget = pickClearLaneOffset(rider, [-0.65, -0.45, -0.78], localPeers);
      } else if (canSafelyMergeToCenter(rider, localPeers)) {
        rider.pacelineLaneTarget = 0.0;
      }
    } else if (!rider.followTargetId && rider.pacelinePhase !== 'rotating-off') {
      // Between 5Hz tactical decisions, keep active passing/recovery lanes unobstructed,
      // route pack followers cleanly around stalling/recovering wheels so groups don't split behind one slow rider,
      // and give closing followers a gentle half-wheel shock-absorber step.
      const myGroup = groups.find((g) => g.riderIds.includes(rider.id));
      const myGroupRiders = myGroup ? allRiders.filter((r) => myGroup.riderIds.includes(r.id)) : [];
      const groupPaceMps = getActiveGroupPaceMps(myGroup, myGroupRiders, rider.speed || 10.0);

      const desiredLane = rider.pacelineLaneTarget ?? 0;
      const isSquadEscort = Boolean(rider.isUserTeam && rider.stageJob?.startsWith('protect-'));
      const leaderPullingDomsAhead =
        rider.targetRole === 'draft'
          ? getActiveTeamPullingDomsInGroup(rider, myGroupRiders)
              .filter((m) => m.distance > rider.distance + 0.25)
              .sort((a, b) => a.distance - b.distance)
          : [];
      const targetPullingDom = leaderPullingDomsAhead[0];

      if (rider.targetRole === 'recover' || rider.isPullOrderRecovering) {
        if (desiredLane >= 0.35 && isLaneOccupied(rider, desiredLane, localPeers, 1.8, 2.0, 0.20)) {
          rider.pacelineLaneTarget = pickClearLaneOffset(rider, [0.55, 0.72, 0.38], localPeers);
        }
      } else if (rider.targetRole === 'pull' && desiredLane <= -0.28) {
        if (isLaneOccupied(rider, desiredLane, localPeers, 1.8, 2.2, 0.20)) {
          rider.pacelineLaneTarget = pickClearLaneOffset(rider, [-0.38, -0.62, -0.82], localPeers);
        }
      } else if (targetPullingDom) {
        // Leader in Sit-In/Draft with an active pulling domestique ahead: steer smoothly onto their wheel
        // or slide through an open pack lane if rival traffic blocks the corridor between them.
        const domGap = targetPullingDom.distance - rider.distance;
        const domLane = targetPullingDom.pacelineLaneTarget ?? targetPullingDom.laneOffset ?? 0.0;
        if (domGap > 3.4) {
          const blockedInLane = localPeers.some(
            (o) =>
              o.id !== targetPullingDom.id &&
              o.pacelinePhase !== 'rotating-off' &&
              o.distance > rider.distance + 0.2 &&
              o.distance < targetPullingDom.distance - 0.35 &&
              Math.abs((o.laneOffset ?? 0) - (rider.laneOffset ?? 0)) < 0.28
          );
          if (blockedInLane) {
            rider.pacelineLaneTarget = pickClearLaneOffset(
              rider,
              [-0.36, 0.36, -0.58, 0.58],
              localPeers,
              1.45,
              1.9,
              0.19
            );
          } else {
            rider.pacelineLaneTarget = pickClearLaneOffset(
              rider,
              [domLane, 0.0, -0.28, 0.28],
              localPeers,
              1.45,
              1.85,
              0.18
            );
          }
        } else if (domGap <= 2.15 && Math.abs((rider.laneOffset ?? 0) - domLane) < 0.20 && rider.speed > targetPullingDom.speed + 0.12) {
          const sideBias = (rider.laneOffset ?? 0) <= domLane ? -1 : 1;
          rider.pacelineLaneTarget = pickClearLaneOffset(
            rider,
            [Math.max(-0.4, Math.min(0.4, domLane + sideBias * 0.25)), domLane],
            localPeers,
            1.4,
            1.75,
            0.18
          );
        } else {
          rider.pacelineLaneTarget = pickClearLaneOffset(
            rider,
            [domLane, 0.0, domLane >= 0 ? -0.24 : 0.24],
            localPeers,
            1.4,
            1.75,
            0.18
          );
        }
      } else if (!isSquadEscort && rider.pacelinePhase !== 'pulling' && desiredLane > -0.62 && desiredLane < 0.62) {
        const closingAhead = localPeers
          .filter(
            (o) =>
              o.pacelinePhase !== 'rotating-off' &&
              o.distance > rider.distance + 0.25 &&
              o.distance - rider.distance <= 4.60 &&
              Math.abs((o.laneOffset ?? 0) - (rider.laneOffset ?? 0)) < 0.23
          )
          .sort((a, b) => a.distance - b.distance)[0];

        if (closingAhead) {
          const closingGap = closingAhead.distance - rider.distance;
          const isSlowObstacleAhead =
            closingAhead.targetRole === 'recover' ||
            !!closingAhead.isPullOrderRecovering ||
            !!closingAhead.isBonked ||
            (closingAhead.speed < groupPaceMps - 0.30 && rider.speed - closingAhead.speed > 0.25);

          if (isSlowObstacleAhead) {
            // Smoothly steer around a noticeably slower/recovering rider into open pack draft rather than braking behind them
            const aheadLane = closingAhead.laneOffset ?? 0;
            const sideBias = (rider.laneOffset ?? 0) <= aheadLane ? -1 : 1;
            const bypassCandidates = [
              aheadLane + sideBias * 0.40,
              aheadLane - sideBias * 0.40,
              aheadLane + sideBias * 0.56,
              aheadLane - sideBias * 0.56,
            ]
              .map((c) => Math.max(-0.62, Math.min(0.62, Math.round(c * 100) / 100)))
              .filter((c) => Math.abs(c - aheadLane) >= 0.26);
            if (bypassCandidates.length > 0) {
              rider.pacelineLaneTarget = pickClearLaneOffset(
                rider,
                bypassCandidates,
                localPeers,
                1.5,
                2.1,
                0.20
              );
            }
          } else {
            const isCompressing =
              closingGap <= 2.15 || (rider.speed - closingAhead.speed > 0.12 && closingGap <= 3.05);
            if (isCompressing) {
              const aheadLane = closingAhead.laneOffset ?? 0;
              const sideBias = (rider.laneOffset ?? 0) <= aheadLane ? -1 : 1;
              const rawCandidates = [
                aheadLane + sideBias * 0.26,
                aheadLane - sideBias * 0.26,
                aheadLane + sideBias * 0.34,
                aheadLane - sideBias * 0.34,
              ]
                .map((c) => Math.max(-0.40, Math.min(0.40, Math.round(c * 100) / 100)))
                .filter((c) => Math.abs(c - aheadLane) >= 0.20);
              if (rawCandidates.length > 0) {
                rider.pacelineLaneTarget = pickClearLaneOffset(
                  rider,
                  rawCandidates,
                  localPeers,
                  1.45,
                  1.85,
                  0.18
                );
              }
            }
          }
        } else {
          // Hold current half-wheel cushion gently until well clear ahead, then return to 0.0
          const centerBlocked = !canSafelyMergeToCenter(rider, localPeers, 0.21);
          const holdingHalfWheel =
            Math.abs(desiredLane) >= 0.18 &&
            localPeers.some(
              (o) =>
                o.distance > rider.distance &&
                o.distance - rider.distance <= 2.65 &&
                Math.abs(o.laneOffset ?? 0) < 0.21
            );
          if (desiredLane === 0 && Math.abs(rider.laneOffset ?? 0) >= 0.22 && centerBlocked) {
            rider.pacelineLaneTarget = rider.laneOffset < 0 ? -0.28 : 0.28;
          } else if (desiredLane !== 0 && !centerBlocked && !holdingHalfWheel) {
            rider.pacelineLaneTarget = 0.0;
          }
        }
      }
    }
  }
}

/**
 * Smooth peloton compression & overlap resolution (zero position teleports).
 * Prevents drafting riders from riding through wheels ahead by gently trimming closing
 * speed over dtSeconds and stepping sideways into a half-wheel cushion when compressed.
 *
 * Bypassed for:
 * - Active front pullers (pacelinePhase === 'pulling')
 * - Attackers and chasers (targetRole === 'attack' | 'chase')
 * - Riders actively steering through passing (<= -0.28) or drop-back (>= 0.35) lanes
 */
export function applyPacelineCollisionAutoBrake(
  riders: RiderState[],
  dtSeconds: number = 1 / 60
): void {
  const dt = Math.max(1 / 120, Math.min(0.25, dtSeconds));
  // Sort riders by distance descending (lead rider first)
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  // Minimum center distance: 1.75m bike length + 0.30m tire clearance = 2.05m
  const MIN_CENTER_DISTANCE = BIKE_LENGTH + 0.30;

  for (let i = 1; i < sorted.length; i++) {
    const rider = sorted[i];
    if (rider.hasFinished) continue;

    const targetLane = rider.pacelineLaneTarget ?? 0;
    const isSteeringInPassOrDropLane = targetLane <= -0.28 || targetLane >= 0.35;

    // Bypassed if pulling, attacking/chasing, rotating-off, or actively steering out in pass/drop lane
    if (
      rider.pacelinePhase === 'pulling' ||
      rider.pacelinePhase === 'rotating-off' ||
      rider.targetRole === 'attack' ||
      rider.targetRole === 'chase' ||
      rider.targetRole === 'recover' ||
      isSteeringInPassOrDropLane
    ) {
      continue;
    }

    // Find closest rider ahead in the same longitudinal rail (|laneOffset diff| < 0.20)
    let closestLeader: RiderState | null = null;
    let minGap = Infinity;

    for (let j = 0; j < i; j++) {
      const ahead = sorted[j];
      if (ahead.hasFinished) continue;
      const gap = ahead.distance - rider.distance;
      if (gap > 0 && gap < minGap) {
        const laneDiff = Math.abs((rider.laneOffset ?? 0) - (ahead.laneOffset ?? 0));
        if (laneDiff < 0.20) {
          minGap = gap;
          closestLeader = ahead;
        }
      }
    }

    if (closestLeader && minGap < MIN_CENTER_DISTANCE) {
      const overlap = MIN_CENTER_DISTANCE - minGap;
      const hasReserve = !rider.isBonked && (rider.wPrimeBal ?? 15000) > 500;
      const isDeepOverlap = minGap < MIN_CENTER_DISTANCE * 0.90;
      const trainerOvertaking =
        Boolean(rider.isTrainerControlled) &&
        !rider.followTargetId &&
        rider.power > closestLeader.power * 1.06;
      const leaderIsDroppingObstacle =
        trainerOvertaking ||
        (!rider.followTargetId &&
          (closestLeader.targetRole === 'recover' ||
            !!closestLeader.isPullOrderRecovering ||
            !!closestLeader.isBonked));

      // Gentle half-wheel / passing lateral slide first when closing onto a recovering/bonked obstacle or trainer-overtaking
      if (!rider.followTargetId && (minGap < MIN_CENTER_DISTANCE * 0.96 || leaderIsDroppingObstacle)) {
        const nearby = sorted.slice(Math.max(0, i - 6), Math.min(sorted.length, i + 6));
        const leaderLane = closestLeader.laneOffset ?? 0;
        const stepSize = leaderIsDroppingObstacle ? 0.38 : 0.26;
        const leftOption = Math.max(-0.56, leaderLane - stepSize);
        const rightOption = Math.min(0.56, leaderLane + stepSize);
        const leftClear = Math.abs(leftOption - leaderLane) >= 0.20 && !isLaneOccupied(rider, leftOption, nearby, 1.5, 1.85, 0.18);
        const rightClear = Math.abs(rightOption - leaderLane) >= 0.20 && !isLaneOccupied(rider, rightOption, nearby, 1.5, 1.85, 0.18);

        let slideGoal = rider.laneOffset ?? 0;
        if (leftClear && rightClear) {
          slideGoal = (rider.laneOffset ?? 0) <= leaderLane ? leftOption : rightOption;
        } else if (leftClear) {
          slideGoal = leftOption;
        } else if (rightClear) {
          slideGoal = rightOption;
        } else {
          const wideLeft = Math.max(-0.74, leaderLane - 0.28);
          const wideRight = Math.min(0.74, leaderLane + 0.28);
          slideGoal = (rider.laneOffset ?? 0) <= leaderLane ? wideLeft : wideRight;
        }

        const maxLateralStep = (trainerOvertaking ? 2.6 : leaderIsDroppingObstacle ? 2.1 : 1.25) * dt;
        const deltaLane = Math.max(-maxLateralStep, Math.min(maxLateralStep, slideGoal - (rider.laneOffset ?? 0)));
        rider.laneOffset = (rider.laneOffset ?? 0) + deltaLane;
      }

      // Smooth speed gap adjustment (never snap/teleport rider.distance backward).
      // Soften longitudinal speed trim when actively stepping around a recovering/bonked obstacle or trainer-overtaking.
      if ((!leaderIsDroppingObstacle || isDeepOverlap) && !trainerOvertaking) {
        const easeOutMps = hasReserve
          ? overlap > 0.35
            ? Math.min(0.32, (overlap - 0.35) * 0.50)
            : 0
          : Math.min(0.85, overlap * 0.75);
        const targetMatchSpeed = Math.max(0, closestLeader.speed - easeOutMps);

        if (rider.speed > targetMatchSpeed) {
          const decelBlend = isDeepOverlap
            ? Math.min(1.0, Math.max(0.18, dt * 14.0))
            : leaderIsDroppingObstacle
            ? Math.min(1.0, Math.max(0.05, dt * 3.0))
            : Math.min(1.0, Math.max(0.10, dt * 6.5));
          rider.speed += (targetMatchSpeed - rider.speed) * decelBlend;
          if (Math.abs(rider.speed - targetMatchSpeed) < 0.02) {
            rider.speed = targetMatchSpeed;
          }
        }

        if (
          !leaderIsDroppingObstacle &&
          !rider.isTrainerControlled &&
          rider.controlMode === 'tactical' &&
          rider.power > closestLeader.power
        ) {
          const powerBlend = isDeepOverlap
            ? Math.min(1.0, Math.max(0.15, dt * 10.0))
            : Math.min(1.0, Math.max(0.10, dt * 5.5));
          rider.power += (closestLeader.power - rider.power) * powerBlend;
        }
      }
    }
  }
}

/**
 * Triggers chase motivation and harmony boost in the remaining group when a rider attacks.
 * - Remaining group gets an instant +25 harmony boost (capped at 100).
 * - Group gains 10 seconds of drain protection immunity.
 * - Fit sitting-in riders have a 65% chance to switch to 'pull' (Rotate & Pull) to help chase.
 * - Clears angry badges on cooperating chase riders.
 */
export function triggerChaseMotivation(
  attackerId: string,
  groups: PelotonGroup[],
  allRiders: RiderState[],
  conversionProbability: number = 0.65
): { boostedGroupId?: string; convertedRiderIds: string[] } {
  // Find group containing the attacker (or closest group right behind the attacker)
  let group = groups.find((g) => g.riderIds.includes(attackerId));
  const convertedRiderIds: string[] = [];

  // If the attacker already separated into their own group, find the group immediately behind
  if (!group || group.riderIds.length === 1) {
    const attacker = allRiders.find((r) => r.id === attackerId);
    if (attacker) {
      const behindGroups = groups.filter((g) => g.leadDistance < attacker.distance && g.riderIds.length >= 2);
      if (behindGroups.length > 0) {
        group = behindGroups.sort((a, b) => b.leadDistance - a.leadDistance)[0];
      }
    }
  }

  if (!group || group.riderIds.length < 2) {
    return { convertedRiderIds };
  }

  // Instant +25 point harmony boost capped at 100
  group.harmony = Math.min(100, (group.harmony ?? 100) + 25);
  // Temporary 10-second drain protection
  group.drainProtectionTimer = 10.0;

  // Find remaining riders in this group (excluding the attacker)
  const chaseRiders = allRiders.filter((r) => group!.riderIds.includes(r.id) && r.id !== attackerId);
  const speeches = ['Close that gap!', 'Working together!', "Let's chase!", 'Shut it down!'];

  for (const r of chaseRiders) {
    // Synchronize rider harmony to the boosted group harmony
    r.harmony = group.harmony;

    // Clear angry emojis on chase group members
    if (r.statusEmoji === '😠' || r.statusEmoji === '😤') {
      r.statusEmoji = null;
      r.statusEmojiTimer = 0;
    }

    // Fit sitting-in riders (targetRole === 'draft' or 'recover') have high chance (65%) to switch to pull
    const isSittingIn = r.targetRole === 'draft' || r.targetRole === 'recover';
    const isFit = !r.isBonked && (r.wPrimeBal / (r.wPrimeMax || 20000)) > 0.30;

    if (isSittingIn && isFit) {
      if (Math.random() < conversionProbability) {
        r.targetRole = 'pull';
        const claimedSpeech = pickAndClaimRaceComment(allRiders, speeches);
        if (claimedSpeech) {
          r.recentSpeech = claimedSpeech;
          r.recentSpeechTimer = 2.5;
        }
        r.statusEmoji = '🚴';
        r.statusEmojiTimer = 2.5;
        convertedRiderIds.push(r.id);
      }
    }
  }

  return { boostedGroupId: group.id, convertedRiderIds };
}

export interface YellToPullResult {
  eligibleCount: number;
  convertedRiderIds: string[];
  convertedRiderNames: string[];
  message: string;
}

/**
 * Player yells at sit-in AI riders in the same group to rotate and take pulls.
 * Persuasion odds scale with group harmony and each rider's remaining W' reserves.
 * Converted riders switch to 'pull' with a 45s role lock so they hold the rotation.
 */
export function triggerYellToPull(
  callerId: string,
  groups: PelotonGroup[],
  allRiders: RiderState[],
  randomFn: () => number = Math.random
): YellToPullResult {
  const caller = allRiders.find((r) => r.id === callerId);
  const group = groups.find((g) => g.riderIds.includes(callerId));

  if (!caller || !group || group.riderIds.length < 2) {
    return {
      eligibleCount: 0,
      convertedRiderIds: [],
      convertedRiderNames: [],
      message: 'No riders nearby to yell at!',
    };
  }

  if (tryClaimRaceComment(allRiders, 'Work with me!')) {
    caller.recentSpeech = 'Work with me!';
    caller.recentSpeechTimer = 2.8;
  }
  caller.statusEmoji = '📣';
  caller.statusEmojiTimer = 2.8;

  const isTeamMode = caller.raceMode === 'team';
  const eligible = allRiders.filter((r) => {
    if (!group.riderIds.includes(r.id) || r.id === callerId || r.isPlayer) return false;
    if (r.isBonked || r.hasFinished) return false;
    if (r.targetRole !== 'draft' && r.targetRole !== 'recover') return false;
    // In Team Race, teammates already follow Team Orders directly
    if (isTeamMode && caller.team && r.team === caller.team) return false;
    return true;
  });

  if (eligible.length === 0) {
    return {
      eligibleCount: 0,
      convertedRiderIds: [],
      convertedRiderNames: [],
      message: 'Everyone eligible in your group is already riding!',
    };
  }

  const convertedRiderIds: string[] = [];
  const convertedRiderNames: string[] = [];
  const acceptSpeeches = ["Alright, I'll pull!", 'Rolling through!', 'Fair point, on front!', 'Let us work!'];
  const refuseSpeeches = ['Save your breath!', 'Not pulling today!', 'My legs are cooked!'];

  const groupHarmony = group.harmony ?? 100;
  let refusedSpoke = false;

  for (const r of eligible) {
    const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
    const harmonyAdj = (groupHarmony - 50) * 0.003; // -0.15 to +0.15
    const wPrimeAdj = wRatio < 0.30 ? -0.25 : wRatio > 0.70 ? 0.10 : 0;
    const prob = Math.max(0.15, Math.min(0.65, 0.38 + harmonyAdj + wPrimeAdj));

    if (randomFn() < prob) {
      r.targetRole = 'pull';
      r.roleCooldown = 45.0; // Stay in rotation for at least 45s
      if (wRatio > 0.22) {
        r.isRecoveringWPrime = false;
      }
      const acceptText = pickAndClaimRaceComment(allRiders, acceptSpeeches, randomFn);
      if (acceptText) {
        r.recentSpeech = acceptText;
        r.recentSpeechTimer = 2.8;
      }
      r.statusEmoji = '🚴';
      r.statusEmojiTimer = 2.8;
      convertedRiderIds.push(r.id);
      convertedRiderNames.push(r.name);
    } else if (!refusedSpoke && randomFn() < 0.5) {
      refusedSpoke = true;
      const refuseText = pickAndClaimRaceComment(allRiders, refuseSpeeches, randomFn);
      if (refuseText) {
        r.recentSpeech = refuseText;
        r.recentSpeechTimer = 2.4;
      }
      r.statusEmoji = '🙅';
      r.statusEmojiTimer = 2.4;
    }
  }

  if (convertedRiderIds.length > 0) {
    group.harmony = Math.min(100, groupHarmony + 10);
  }

  const message =
    convertedRiderIds.length > 0
      ? `📣 You yelled at the pack — ${convertedRiderIds.length} rider${convertedRiderIds.length > 1 ? 's' : ''} (${convertedRiderNames.slice(0, 3).map((n) => n.split(' ').slice(-1)[0]).join(', ')}${convertedRiderNames.length > 3 ? '…' : ''}) agree to rotate and pull!`
      : '📣 You yelled at the pack to pull, but the sit-in riders shook their heads!';

  return {
    eligibleCount: eligible.length,
    convertedRiderIds,
    convertedRiderNames,
    message,
  };
}



