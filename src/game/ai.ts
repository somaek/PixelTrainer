/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  RiderArchetype,
  PelotonGroup,
  AeroPosture,
  TacticalRole,
  TeamOrder,
  CourseBanner,
} from './types.ts';
import { getSectorAtDistance, getActiveRoute } from './track.ts';
import {
  calculateTacticalWattage,
  calculateRegulatedPullWattage,
  getActiveTeamPullingDomsInGroup,
  isTeamPelotonGroup,
  getDesignatedControllingPacerIdsForGroup,
  pickClearLaneOffset,
  canSafelyMergeToCenter,
} from './drafting.ts';
import {
  tryClaimRaceComment,
  pickAndClaimRaceComment,
} from './commentCooldown.ts';
import { calculateDraftFollowWattage, calculateSprintPower, BIKE_LENGTH } from './physics.ts';
import { createPeloton, hasPhenotype, isLeaderTeamRole } from './roster.ts';
import { GEL_COOLDOWN_SECONDS, GEL_GLYCOGEN_RESTORE_PERCENT } from './nutrition.ts';
import { analyzeStageProfile } from './stageTactics.ts';

export function createInitialRiders(playerRiderId?: string): RiderState[] {
  return createPeloton(playerRiderId || "pro-tadej-pogacar");
}

/**
 * Returns true if an attacking domestique is early in the race (< 50%) and already
 * several minutes behind on GC (>= 120s), making them low-threat for the peloton/GC.
 */
export function isLowThreatEarlyGcDomestique(
  attacker: RiderState,
  raceProgress?: number
): boolean {
  if (attacker.isPlayer || attacker.teamRole !== 'domestique') return false;
  const activeRoute = getActiveRoute();
  const totalDistMeters = Math.max(1000, (activeRoute?.totalDistanceKm || 48.5) * 1000);
  const progress = raceProgress ?? Math.max(0, Math.min(1, attacker.distance / totalDistMeters));
  if (progress >= 0.50) return false;
  return (attacker.gcTimeGapSeconds ?? 0) >= 120;
}

export function hasLeadOutPhenotype(rider: { phenotype?: string }): boolean {
  return (
    hasPhenotype(rider, 'lead-out') ||
    hasPhenotype(rider, 'leadout') ||
    hasPhenotype(rider, 'lead out')
  );
}

export function getLeadOutPriorityScore(rider: RiderState): number {
  const wPrimeRatio = rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
  let score = (rider.rating ?? 50) * 4 + (rider.criticalPower || 300) * 0.1 + wPrimeRatio * 20;
  if (hasLeadOutPhenotype(rider)) {
    score += 1000;
  } else if (
    hasPhenotype(rider, 'rouleur') ||
    hasPhenotype(rider, 'classics') ||
    hasPhenotype(rider, 'sprinter')
  ) {
    score += 80;
  }
  if (rider.targetRole === 'pull' && rider.pacelinePhase === 'pulling') {
    score += 12;
  }
  return score;
}

export function getLeadOutTargetLeader(params: {
  teamName?: string;
  groupRiders: RiderState[];
  focusedUserTeammate?: RiderState;
  upcomingBanners?: CourseBanner[];
  totalDistanceKm?: number;
}): RiderState | undefined {
  const { teamName, groupRiders, focusedUserTeammate, upcomingBanners = [], totalDistanceKm = 48.5 } = params;
  if (!teamName) return focusedUserTeammate;
  const squadLeaders = groupRiders.filter(
    (m) => m.team === teamName && isLeaderTeamRole(m.teamRole) && !m.hasFinished && !m.isBonked
  );
  if (squadLeaders.length === 0) return focusedUserTeammate;

  if (
    focusedUserTeammate &&
    isLeaderTeamRole(focusedUserTeammate.teamRole) &&
    squadLeaders.some((l) => l.id === focusedUserTeammate.id)
  ) {
    return focusedUserTeammate;
  }

  const refDistance = focusedUserTeammate?.distance ?? squadLeaders[0].distance;
  const nextSprint = upcomingBanners
    .filter((b) => b.type === 'sprint' && b.distanceKm * 1000 >= refDistance - 50)
    .sort((a, b) => a.distanceKm - b.distanceKm)[0];
  const distToSprintM = nextSprint ? nextSprint.distanceKm * 1000 - refDistance : Infinity;
  const distToFinishM = Math.max(0, totalDistanceKm * 1000 - refDistance);
  const sprintContext = distToSprintM <= 3500 || distToFinishM <= 4500;

  if (sprintContext) {
    const sprintLeader = squadLeaders.find(
      (l) => l.teamTarget === 'sprint' || hasPhenotype(l, 'sprinter') || l.archetype === 'sprinter'
    );
    if (sprintLeader) return sprintLeader;
  }

  return (
    squadLeaders.find((l) => l.teamRole === 'leader') ||
    squadLeaders.find((l) => l.teamRole === 'secondary-leader') ||
    squadLeaders.find((l) => l.teamRole === 'third-leader') ||
    squadLeaders[0]
  );
}

/**
 * Selects up to 2 eligible healthy domestiques in the group to form a short Lead Out train,
 * prioritizing riders with the Lead-out phenotype first, then strongest rider rating/CP/W'.
 */
export function getLeadOutTrainRiders(
  teamName: string | undefined,
  groupRiders: RiderState[],
  maxTrainSize: number = 2
): RiderState[] {
  if (!teamName) return [];
  const eligible = groupRiders.filter((m) => {
    if (m.team !== teamName || m.teamRole !== 'domestique' || m.isPlayer || m.isBonked || m.hasFinished) {
      return false;
    }
    if (m.isPullOrderRecovering) return false;
    const wRatio = m.wPrimeMax && m.wPrimeMax > 0 ? m.wPrimeBal / m.wPrimeMax : 1.0;
    return wRatio >= 0.20;
  });

  return [...eligible]
    .sort((a, b) => getLeadOutPriorityScore(b) - getLeadOutPriorityScore(a) || a.bib - b.bib)
    .slice(0, maxTrainSize);
}

/**
 * Updates persistent Group 1 presence and time-outside-Group-1 tracking for every rider.
 * Used in the second half of a stage to distinguish a leader who has never been in Group 1
 * from one who dropped out of Group 1 (< 60s vs >= 60s ago).
 */
export function updateGroup1LeaderTracking(
  riders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number
): void {
  if (groups.length === 0) return;
  const riderById = new Map(riders.map((r) => [r.id, r]));
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    for (const id of group.riderIds) {
      const r = riderById.get(id);
      if (!r || r.hasFinished) continue;
      if (gIdx === 0) {
        r.wasInGroup1 = true;
        r.outsideGroup1Seconds = 0;
      } else {
        r.outsideGroup1Seconds = (r.outsideGroup1Seconds ?? 0) + dtSeconds;
      }
    }
  }
}

/**
 * Determines if an attacking rider represents a dangerous GC, rival, or high-threat move
 * that the peloton and rivals must actively mark and chase.
 */
export function isDangerousAttacker(attacker: RiderState, raceProgress?: number): boolean {
  if (attacker.isPlayer) return true;
  if (isLowThreatEarlyGcDomestique(attacker, raceProgress)) return false;
  if (attacker.isRival) return true;
  if (
    attacker.teamRole === 'leader' ||
    attacker.teamRole === 'secondary-leader' ||
    attacker.teamRole === 'third-leader'
  ) {
    return true;
  }
  if ((attacker.rating ?? 0) >= 38.0) return true;
  return false;
}

function getProtectedLeaderForJob(
  rider: RiderState,
  allRiders: RiderState[]
): RiderState | undefined {
  if (rider.stageJob === 'protect-leader') {
    return allRiders.find((r) => r.team === rider.team && r.teamRole === 'leader');
  }
  if (rider.stageJob === 'protect-secondary') {
    return allRiders.find((r) => r.team === rider.team && r.teamRole === 'secondary-leader');
  }
  if (rider.stageJob === 'protect-third') {
    return allRiders.find((r) => r.team === rider.team && r.teamRole === 'third-leader');
  }
  return undefined;
}

function shouldProtectorDropBack(
  rider: RiderState,
  protectedLeader: RiderState | undefined,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  myGroupIdxGlobal: number,
  isSolo: boolean,
  distToGoMeters: number
): boolean {
  if (!protectedLeader || protectedLeader.hasFinished || distToGoMeters <= 800) return false;
  const protectedGroupIdx = groups.findIndex((g) => g.riderIds.includes(protectedLeader.id));

  if (protectedGroupIdx !== -1 && myGroupIdxGlobal !== -1 && myGroupIdxGlobal < protectedGroupIdx) {
    const myGroup = groups[myGroupIdxGlobal];
    const protectedGroup = groups[protectedGroupIdx];
    const myGroupTail = myGroup
      ? Math.min(
          ...myGroup.riderIds
            .map((id) => allRiders.find((r) => r.id === id)?.distance)
            .filter((d): d is number => typeof d === 'number')
        )
      : rider.distance;
    const interGroupGap = myGroupTail - (protectedGroup?.leadDistance ?? protectedLeader.distance);
    if (interGroupGap >= 24.0) {
      return true;
    }
    if (isSolo && rider.targetRole === 'pull' && interGroupGap < 16.0) {
      return false;
    }
  }
  const soloThreshold = rider.targetRole === 'pull' ? 24 : 12;
  if (isSolo && rider.distance - protectedLeader.distance > soloThreshold) {
    return true;
  }

  // Group clustering merges riders 8.5m-16m ahead of the trailing group's nose;
  // only finish an already-active Z1 drop-back until physically behind the front riders of the group behind.
  // Never snap into Z1 drop-back merely from riding slightly ahead inside the same group!
  if (protectedGroupIdx !== -1 && myGroupIdxGlobal === protectedGroupIdx && rider.targetRole === 'recover') {
    const protectedGroup = groups[protectedGroupIdx];
    const packPeers = protectedGroup.riderIds
      .map((id) => allRiders.find((r) => r.id === id))
      .filter(
        (r): r is RiderState =>
          !!r &&
          r.id !== rider.id &&
          !(r.targetRole === 'recover' && r.distance > protectedLeader.distance + 4)
      )
      .sort((a, b) => b.distance - a.distance);

    if (packPeers.length > 0) {
      const anchor = packPeers.length >= 2 ? packPeers[1] : packPeers[0];
      const clearanceDist = anchor.distance - 1.75;
      const stillAheadOfFrontRiders =
        rider.distance > clearanceDist && rider.distance > protectedLeader.distance + 1.5;

      if (stillAheadOfFrontRiders) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Evaluates whether another rider is a direct standings rival that this rider's stageJob
 * instructs them to mark (within ±4 standings places or top 3 overall in that classification).
 */
export function isMarkedRivalForJob(rider: RiderState, other: RiderState): boolean {
  if (!other || other.id === rider.id || other.hasFinished) return false;
  if (other.team && rider.team && other.team === rider.team) return false;

  const job = rider.stageJob;
  if (!job) return false;

  if (job === 'protect-gc' || job === 'mark-gc') {
    if (rider.gcRank != null && other.gcRank != null) {
      return Math.abs(other.gcRank - rider.gcRank) <= 4 || other.gcRank <= 3;
    }
    return Boolean(other.teamTarget === 'gc' || other.isRival || (other.rating ?? 0) >= 39.5);
  }

  if (job === 'protect-kom' || job === 'mark-kom') {
    if (rider.komRank != null && other.komRank != null) {
      return Math.abs(other.komRank - rider.komRank) <= 4 || other.komRank <= 3;
    }
    return Boolean(other.teamTarget === 'kom' || hasPhenotype(other, 'climber'));
  }

  if (job === 'protect-sprint') {
    if (rider.sprintRank != null && other.sprintRank != null) {
      return Math.abs(other.sprintRank - rider.sprintRank) <= 4 || other.sprintRank <= 3;
    }
    return Boolean(other.teamTarget === 'sprint' || hasPhenotype(other, 'sprinter'));
  }

  return false;
}

export interface AttackReactionResult {
  isDangerous: boolean;
  reactingRiderIds: string[];
  reactingRiderNames: string[];
  boostedGroupId?: string;
}

/**
 * Evaluates peloton and rival tactical reactions when a rider attacks:
 * - High-profile attacks (rivals, leaders, player, high-rated riders) trigger immediate
 *   marking by up to 2 qualified rivals jumping on the wheel, while the pack rallies into a chase.
 * - Low-threat domestique moves are let go with minimal chase effort.
 */
export function triggerTacticalAttackResponse(
  attackerId: string,
  groups: PelotonGroup[],
  allRiders: RiderState[],
  forceJump: boolean = false,
  totalDistanceKm?: number
): AttackReactionResult {
  const attacker = allRiders.find((r) => r.id === attackerId);
  if (!attacker) {
    return { isDangerous: false, reactingRiderIds: [], reactingRiderNames: [] };
  }

  const activeRoute = getActiveRoute();
  const totalDistKm = totalDistanceKm ?? activeRoute?.totalDistanceKm ?? 48.5;
  const raceProgress = Math.max(0, Math.min(1, attacker.distance / Math.max(1000, totalDistKm * 1000)));
  const isDangerous = isDangerousAttacker(attacker, raceProgress);

  // Early-race conservation: In the first 3.5 km on real courses, peloton rides conservatively
  // and does not panic-chase or send rivals jumping across early moves
  if (!forceJump && attacker.distance < 3500 && totalDistKm > 10) {
    return { isDangerous: false, reactingRiderIds: [], reactingRiderNames: [] };
  }

  // Find the group containing the attacker (or closest group within 40m behind)
  let attackerGroup = groups.find((g) => g.riderIds.includes(attackerId));
  if (!attackerGroup || attackerGroup.riderIds.length === 1) {
    const behindGroups = groups.filter((g) => g.leadDistance <= attacker.distance && g.riderIds.length >= 2);
    if (behindGroups.length > 0) {
      attackerGroup = behindGroups.sort((a, b) => b.leadDistance - a.leadDistance)[0];
    }
  }

  // Low-threat / GC-distant early domestiques: peloton lets them slip away cleanly;
  // only other domestiques holding 'breakaway' instructions may jump to join the move.
  if (!isDangerous) {
    if (isLowThreatEarlyGcDomestique(attacker, raceProgress) && attackerGroup) {
      const breakReactors = allRiders
        .filter((r) => {
          if (!attackerGroup!.riderIds.includes(r.id)) return false;
          if (r.id === attackerId || r.isPlayer || r.isBonked) return false;
          if (r.team && r.team === attacker.team) return false;
          if (r.stageJob !== 'breakaway') return false;
          const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
          if (wRatio < 0.60) return false;
          if (r.attackCooldown && r.attackCooldown > 0) return false;
          if (r.raceMode === 'team' && r.team) {
            const myGrpIdx = groups.findIndex((g) => g.id === attackerGroup!.id);
            const teamBusy = allRiders.some((m) => {
              if (m.id === r.id || m.team !== r.team || m.hasFinished) return false;
              if (m.targetRole === 'attack' || m.targetRole === 'chase') return true;
              const mGrpIdx = groups.findIndex((g) => g.riderIds.includes(m.id));
              return myGrpIdx > 0 && mGrpIdx !== -1 && mGrpIdx < myGrpIdx;
            });
            if (teamBusy && !forceJump) return false;
          }
          return true;
        })
        .sort((a, b) => b.wPrimeBal - a.wPrimeBal)
        .slice(0, 2);

      const jumpIds: string[] = [];
      const jumpNames: string[] = [];
      for (const reactor of breakReactors) {
        if (forceJump) {
          reactor.targetRole = 'attack';
          reactor.posture = 'drops';
          reactor.targetPower = Math.round(Math.min(reactor.maxSprintPower, reactor.criticalPower * 1.44));
          reactor.attackCooldown = 45.0;
          reactor.statusEmoji = '⚡';
          reactor.statusEmojiTimer = 3.0;
        } else {
          reactor.attackReactionDelay = 1.0 + Math.random() * 2.0;
          reactor.statusEmoji = '⚡';
          reactor.statusEmojiTimer = 2.0;
        }
        jumpIds.push(reactor.id);
        jumpNames.push(reactor.name);
      }
      return { isDangerous: false, reactingRiderIds: jumpIds, reactingRiderNames: jumpNames };
    }
    return { isDangerous: false, reactingRiderIds: [], reactingRiderNames: [] };
  }

  const reactingRiderIds: string[] = [];
  const reactingRiderNames: string[] = [];

  if (!attackerGroup) {
    return { isDangerous: true, reactingRiderIds, reactingRiderNames };
  }

  // Boost group harmony (+25 capped at 100) and temporary drain protection for the chase
  attackerGroup.harmony = Math.min(100, (attackerGroup.harmony ?? 100) + 25);
  attackerGroup.drainProtectionTimer = 12.0;

  // Candidates to react: non-teammates in the group who aren't the attacker or player
  const candidates = allRiders.filter((r) => {
    if (!attackerGroup!.riderIds.includes(r.id)) return false;
    if (r.id === attackerId || r.isPlayer || r.isBonked) return false;
    if (r.team && r.team === attacker.team) return false;

    // Team Race cohesion: if this candidate already has a teammate attacking, chasing, or ahead in a front group,
    // keep them back in the group (unless final 20% or their own team leader is stuck behind)
    if (r.raceMode === 'team' && r.team) {
      const myGrpIdx = groups.findIndex((g) => g.id === attackerGroup!.id);
      const myLeader = allRiders.find((m) => m.team === r.team && m.teamRole === 'leader');
      const leaderGrpIdx = myLeader ? groups.findIndex((g) => g.riderIds.includes(myLeader.id)) : -1;
      const isLeaderBehind = Boolean(myLeader && leaderGrpIdx > 0 && !myLeader.hasFinished);
      const teammateBusyOrAhead = allRiders.some((m) => {
        if (m.id === r.id || m.team !== r.team || m.hasFinished) return false;
        if (m.targetRole === 'attack' || m.targetRole === 'chase') return true;
        const mGrpIdx = groups.findIndex((g) => g.riderIds.includes(m.id));
        return myGrpIdx > 0 && mGrpIdx !== -1 && mGrpIdx < myGrpIdx;
      });
      if (teammateBusyOrAhead && raceProgress < 0.80 && !isLeaderBehind && !forceJump) {
        return false;
      }
    }
    return true;
  });

  const attackerGroupRiders = allRiders.filter((r) => attackerGroup!.riderIds.includes(r.id));
  const isTeamPeloton = isTeamPelotonGroup(attackerGroupRiders);
  const controllingPacerIds = isTeamPeloton
    ? getDesignatedControllingPacerIdsForGroup(attackerGroup!, allRiders, groups)
    : new Set<string>();

  // 1. Rivals & top contenders (or in multi-team pelotons: leaders & marking specialists) jump to follow the wheel
  const attackerRating = attacker.rating ?? 40.0;
  const potentialJumpers = candidates.filter((r) => {
    const wRatio = (r.wPrimeMax && r.wPrimeMax > 0) ? r.wPrimeBal / r.wPrimeMax : 1.0;
    if (wRatio < 0.60) return false;

    if (isTeamPeloton) {
      const isProtector =
        r.stageJob === 'protect-leader' ||
        r.stageJob === 'protect-secondary' ||
        r.stageJob === 'protect-third';
      if (isProtector) return false;

      const isMarker = r.stageJob === 'mark-gc' || r.stageJob === 'mark-kom';
      const isLeader = isLeaderTeamRole(r.teamRole);
      if (!isLeader && !isMarker) return false;

      if (
        r.stageJob === 'protect-gc' ||
        r.stageJob === 'protect-kom' ||
        r.stageJob === 'protect-sprint' ||
        isMarker
      ) {
        return isMarkedRivalForJob(r, attacker) || (r.stageJob === 'protect-gc' && raceProgress >= 0.85);
      }

      if (r.stageJob === 'earn-sprint-points' && raceProgress < 0.70) {
        return false;
      }

      return Boolean(r.isRival || (r.rating ?? 0) >= attackerRating - 3.5);
    }

    if (r.isRival) return true;
    if ((r.rating ?? 0) >= attackerRating - 3.5) return true;
    return false;
  });

  // Sort by rating descending + W' balance
  potentialJumpers.sort((a, b) => {
    const wRatioA = (a.wPrimeMax && a.wPrimeMax > 0) ? a.wPrimeBal / a.wPrimeMax : 1.0;
    const wRatioB = (b.wPrimeMax && b.wPrimeMax > 0) ? b.wPrimeBal / b.wPrimeMax : 1.0;
    return (b.rating ?? 0) * wRatioA - (a.rating ?? 0) * wRatioB;
  });

  const speeches = ['Covering the move!', 'On your wheel!', 'Not letting you go!', 'Marking the jump!'];
  const selectedJumpers = potentialJumpers.slice(0, 2);
  let groupSpokeThisEvent = !!(attackerGroup.chatterCooldown && attackerGroup.chatterCooldown > 0);

  for (const jumper of selectedJumpers) {
    const ratingFactor = Math.min(0.35, Math.max(0, ((jumper.rating ?? 35) - 35) * 0.03));
    const jumpProb = 0.55 + ratingFactor;
    if (forceJump || Math.random() < jumpProb) {
      if (forceJump) {
        jumper.targetRole = 'attack';
        jumper.posture = 'standing';
        jumper.targetPower = Math.round(Math.min(jumper.maxSprintPower, jumper.criticalPower * 1.50));
        jumper.attackCooldown = 30.0;
        jumper.statusEmoji = '⚡';
        jumper.statusEmojiTimer = 3.5;
        if (!groupSpokeThisEvent) {
          const jumpSpeech = pickAndClaimRaceComment(allRiders, speeches);
          if (jumpSpeech) {
            jumper.recentSpeech = jumpSpeech;
            jumper.recentSpeechTimer = 3.0;
            groupSpokeThisEvent = true;
            attackerGroup.chatterCooldown = 15.0;
          }
        }
      } else {
        // 1-3 second randomized reaction delay before launching the jump
        jumper.attackReactionDelay = 1.0 + Math.random() * 2.0;
        jumper.statusEmoji = '⚡';
        jumper.statusEmojiTimer = 2.0;
      }
      reactingRiderIds.push(jumper.id);
      reactingRiderNames.push(jumper.name);
    }
  }

  // 2. Chase response:
  // In a multi-team peloton, keep pack domestiques & protectors sheltered; only marking specialists
  // match dangerous rivals and 1-2 controlling pacers step onto the front smoothly without exploding the bunch.
  // In smaller groups or non-team races, organize a full group chase.
  const nonJumpers = candidates.filter((r) => !reactingRiderIds.includes(r.id));
  const chaseSpeeches = ['Close that gap!', 'Working together!', "Let's chase!", 'Shut it down!'];
  let packPullResponses = 0;

  for (const chaser of nonJumpers) {
    chaser.harmony = attackerGroup.harmony;
    if (chaser.statusEmoji === '😠' || chaser.statusEmoji === '😤') {
      chaser.statusEmoji = null;
      chaser.statusEmojiTimer = 0;
    }
    const wRatio = (chaser.wPrimeMax && chaser.wPrimeMax > 0) ? chaser.wPrimeBal / chaser.wPrimeMax : 1.0;
    const offChaseCooldown = !chaser.chaseCooldown || chaser.chaseCooldown <= 0;

    if (isTeamPeloton) {
      if (chaser.isUserTeam) continue; // Managed by player Team Orders
      const isMarkerMatch =
        (chaser.stageJob === 'mark-gc' || chaser.stageJob === 'mark-kom') &&
        isMarkedRivalForJob(chaser, attacker);

      if (isMarkerMatch && wRatio >= 0.45 && offChaseCooldown) {
        chaser.targetRole = 'chase';
        chaser.chaseCommitTimer = 10.0;
        chaser.statusEmoji = '🎯';
        chaser.statusEmojiTimer = 2.5;
        if (!groupSpokeThisEvent && !chaser.recentSpeech) {
          if (tryClaimRaceComment(allRiders, 'Marking the move!')) {
            chaser.recentSpeech = 'Marking the move!';
            chaser.recentSpeechTimer = 2.5;
            groupSpokeThisEvent = true;
            attackerGroup.chatterCooldown = 15.0;
          }
        }
      } else if (controllingPacerIds.has(chaser.id) && wRatio >= 0.35 && packPullResponses < 2) {
        chaser.targetRole = 'pull';
        packPullResponses += 1;
        if (!groupSpokeThisEvent && !chaser.recentSpeech) {
          if (tryClaimRaceComment(allRiders, 'Controlling the gap!')) {
            chaser.recentSpeech = 'Controlling the gap!';
            chaser.recentSpeechTimer = 2.5;
            groupSpokeThisEvent = true;
            attackerGroup.chatterCooldown = 15.0;
          }
        }
      }
      continue;
    }

    if (wRatio >= 0.40 && offChaseCooldown) {
      const isNaturalChaser =
        chaser.teamRole === 'domestique' ||
        hasPhenotype(chaser, 'rouleur') ||
        hasPhenotype(chaser, 'time trialist') ||
        chaser.archetype === 'rouleur';
      if (forceJump || isNaturalChaser || Math.random() < 0.70) {
        chaser.targetRole = 'chase';
        chaser.chaseCommitTimer = 10.0;
        chaser.statusEmoji = '🎯';
        chaser.statusEmojiTimer = 2.5;
        if (!groupSpokeThisEvent && !chaser.recentSpeech) {
          const chaseSpeech = pickAndClaimRaceComment(allRiders, chaseSpeeches);
          if (chaseSpeech) {
            chaser.recentSpeech = chaseSpeech;
            chaser.recentSpeechTimer = 2.5;
            groupSpokeThisEvent = true;
            attackerGroup.chatterCooldown = 15.0;
          }
        }
      }
    }
  }

  return {
    isDangerous: true,
    reactingRiderIds,
    reactingRiderNames,
    boostedGroupId: attackerGroup.id,
  };
}

export function updateAiRiderDecisions(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number,
  playerTeamOrder?: TeamOrder,
  upcomingBanners?: CourseBanner[]
): { targetPower: number; posture: AeroPosture; role: TacticalRole; triggerEmoji?: string; speech?: string } {
  // Decrement role, chase commitment, and chase cooldown timers if active
  if (rider.roleCooldown && rider.roleCooldown > 0) {
    rider.roleCooldown = Math.max(0, rider.roleCooldown - dtSeconds);
  }
  if (rider.chaseCommitTimer && rider.chaseCommitTimer > 0) {
    rider.chaseCommitTimer = Math.max(0, rider.chaseCommitTimer - dtSeconds);
  }
  if (rider.chaseCooldown && rider.chaseCooldown > 0) {
    rider.chaseCooldown = Math.max(0, rider.chaseCooldown - dtSeconds);
  }

  const myGroup = groups.find((g) => g.riderIds.includes(rider.id));
  const myGroupIdx = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : 0;
  const activeRoute = getActiveRoute();
  const totalDistanceKm = activeRoute?.totalDistanceKm || 48.5;
  const distToGoMeters = Math.max(0, totalDistanceKm * 1000 - rider.distance);
  const isInsideFinal1500m = distToGoMeters <= 1500;
  const isSolo = myGroup ? myGroup.riderIds.length === 1 : true;
  const isTeamDomestique = rider.raceMode === 'team' && rider.teamRole === 'domestique' && !isSolo && !!myGroup;
  const wPrimeRatio = (rider.wPrimeMax && rider.wPrimeMax > 0) ? rider.wPrimeBal / rider.wPrimeMax : 1.0;

  // Hysteresis W' Energy-Saving State (< 20% trigger -> >= 30% exit)
  // Bypassed only inside the final 1.5km; Team Race domestiques keep their 15% cutoff.
  const wasRecovering = !!rider.isRecoveringWPrime;
  if (rider.isBonked || isInsideFinal1500m || isTeamDomestique) {
    rider.isRecoveringWPrime = false;
  } else if (wPrimeRatio < 0.20) {
    rider.isRecoveringWPrime = true;
  } else if (wPrimeRatio >= 0.30) {
    rider.isRecoveringWPrime = false;
  }
  const isRecoveringTransition = wasRecovering !== !!rider.isRecoveringWPrime;

  const decision = computeAiDecision(
    rider,
    allRiders,
    groups,
    dtSeconds,
    myGroup,
    playerTeamOrder,
    upcomingBanners
  );

  // 1. Pull <-> Draft Role Switch Cooldown (18s hysteresis)
  // Urgent roles ('attack', 'chase', 'recover', 'super-tuck'), W' recovery transitions,
  // and active player Team Orders in-group bypass this cooldown immediately.
  const isPullOrDraftNext = decision.role === 'pull' || decision.role === 'draft';
  const isPullOrDraftPrev = rider.targetRole === 'pull' || rider.targetRole === 'draft';
  const isActiveTeamOrderedDom =
    rider.raceMode === 'team' &&
    rider.teamRole === 'domestique' &&
    Boolean(playerTeamOrder) &&
    allRiders.some((r) => r.isPlayer && r.team === rider.team && !r.hasFinished && myGroup?.riderIds.includes(r.id));

  if (isRecoveringTransition || isActiveTeamOrderedDom) {
    rider.roleCooldown = 0;
  } else if (isPullOrDraftNext && isPullOrDraftPrev && decision.role !== rider.targetRole) {
    if (rider.roleCooldown && rider.roleCooldown > 0) {
      decision.role = rider.targetRole;
      const evalRole = calculateTacticalWattage(rider, rider.targetRole, allRiders, groups);
      decision.targetPower = evalRole.calculatedWatts;
      decision.posture = rider.targetRole === 'pull' ? 'drops' : 'hoods';
    } else {
      rider.roleCooldown = 18.0;
    }
  }

  // 2. Non-desperate Bonk Avoidance Governor:
  // Riders avoid bonking (< 18% W') UNLESS inside the final 1.5km.
  const isDesperate = isInsideFinal1500m;

  if (!isDesperate && !rider.isBonked && wPrimeRatio < 0.18) {
    if (decision.role === 'attack' || decision.role === 'chase') {
      rider.chaseCommitTimer = 0;
      if (isSolo) {
        decision.role = 'recover';
        decision.posture = 'hoods';
        decision.targetPower = Math.round(rider.criticalPower * 0.75);
      } else {
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        decision.role = 'draft';
        decision.posture = 'hoods';
        decision.targetPower = Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90));
      }
    } else if (decision.targetPower > rider.criticalPower * 0.92) {
      decision.targetPower = Math.round(rider.criticalPower * 0.90);
    }
  }

  // 3. Group-Wide Chatter Cooldown (15s) & Global Per-Comment Race Cooldown (120s)
  // If one rider in the group spoke recently, suppress speech bubbles for others;
  // additionally enforce a 2-minute (120s) race-time cooldown before any rider repeats the same comment.
  if (decision.speech) {
    if (myGroup && myGroup.chatterCooldown && myGroup.chatterCooldown > 0) {
      decision.speech = undefined;
    } else if (!tryClaimRaceComment(allRiders, decision.speech)) {
      decision.speech = undefined;
    } else if (myGroup) {
      myGroup.chatterCooldown = 15.0;
    }
  }

  return decision;
}

function computeAiDecision(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number,
  myGroup: PelotonGroup | undefined,
  playerTeamOrder?: TeamOrder,
  upcomingBanners?: CourseBanner[]
): { targetPower: number; posture: AeroPosture; role: TacticalRole; triggerEmoji?: string; speech?: string } {
  // If blown up / bonked, power is severely restricted
  if (rider.isBonked) {
    return {
      targetPower: Math.round(rider.criticalPower * 0.60),
      posture: 'hoods',
      role: 'recover',
      triggerEmoji: '💧',
    };
  }

  const sector = getSectorAtDistance(rider.distance);
  const distanceKm = rider.distance / 1000;
  const wPrimeRatio = (rider.wPrimeMax && rider.wPrimeMax > 0) ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
  const activeRoute = getActiveRoute();
  const totalDistanceKm = activeRoute?.totalDistanceKm || 48.5;
  const totalDistMeters = Math.max(1000, totalDistanceKm * 1000);
  const raceProgress = Math.max(0, Math.min(1, rider.distance / totalDistMeters));
  const isQuietOpening = totalDistanceKm > 10 && raceProgress < 0.25;
  const isPreMidpoint = totalDistanceKm > 10 && raceProgress < 0.50;

  // Decrement attack cooldown timer if active
  if (rider.attackCooldown && rider.attackCooldown > 0) {
    rider.attackCooldown = Math.max(0, rider.attackCooldown - dtSeconds);
  }

  // Tick attack reaction delay if rider decided to follow an attack (1-3s delay)
  if (rider.attackReactionDelay !== undefined) {
    rider.attackReactionDelay -= dtSeconds;
    if (rider.attackReactionDelay <= 0) {
      rider.attackReactionDelay = undefined;
      if (wPrimeRatio >= 0.60 && !rider.isBonked) {
        // 1-3s reaction delay elapsed and rider has >= 60% W': launch the jump to follow the attack!
        const speeches = ['Covering the move!', 'On your wheel!', 'Not letting you go!', 'Marking the jump!'];
        const chosenSpeech = speeches[Math.floor(Math.random() * speeches.length)];
        rider.targetRole = 'attack';
        rider.posture = 'standing';
        rider.targetPower = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.50));
        rider.attackCooldown = 30.0;
        rider.statusEmoji = '⚡';
        rider.statusEmojiTimer = 3.5;
        return {
          targetPower: rider.targetPower,
          posture: rider.posture,
          role: rider.targetRole,
          triggerEmoji: '⚡',
          speech: chosenSpeech,
        };
      } else if (wPrimeRatio >= 0.40 && !rider.isBonked && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        // Between 40% and 60% W': cannot attack, commit to a steady chase instead
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
          speech: 'Closing the gap!',
        };
      }
    }
  }

  const distToGoMeters = Math.max(0, (totalDistanceKm - distanceKm) * 1000);
  const ridersBehind = allRiders.filter((r) => r.id !== rider.id && r.distance < rider.distance);
  const closestBehindDistance = ridersBehind.length > 0 ? Math.max(...ridersBehind.map((r) => r.distance)) : -Infinity;
  const gapOffFront = closestBehindDistance !== -Infinity ? rider.distance - closestBehindDistance : 50.0;
  const isDesperateSitu = distToGoMeters <= 1500;
  const isSoloNow = myGroup ? myGroup.riderIds.length === 1 : true;

  // Active attack persistence:
  // Riders who launch at >= 60% W' commit down to ~22% W' (or deeper inside final 1.5km) before backing off
  if (rider.targetRole === 'attack' && distanceKm < totalDistanceKm - 0.5) {
    const attackBailoutWPrime = isDesperateSitu ? 0.05 : 0.22;
    // Condition 1: W' balance depleted below commitment floor or bonked -> conclude attack
    if (wPrimeRatio < attackBailoutWPrime || rider.isBonked) {
      const priorFailures = rider.failedAttackCount ?? 0;
      rider.attackCooldown = 45.0 * (1 + priorFailures * 0.75); // Escalating cooldown (45s, 78.75s, 112.5s...)
      rider.failedAttackCount = priorFailures + 1;
      if (isSoloNow) {
        return {
          targetPower: Math.round(rider.criticalPower * 0.75),
          posture: 'hoods',
          role: 'recover',
          triggerEmoji: '💧',
          speech: "Backing off to recover!",
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '💧',
        speech: "Caught! Backing off to recover!",
      };
    }

    // Condition 2: Clean breakaway gap established (>= 20m ahead of chase pack)

    if (gapOffFront >= 20.0) {
      // Successfully established breakaway: reset failed attack counter and settle into steady threshold pace (Zone 4)
      rider.failedAttackCount = 0;
      return {
        targetPower: Math.round(rider.criticalPower * 1.03),
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '⚡',
        speech: 'Breakaway established! Settle in!',
      };
    }

    // Condition 3: Still actively drilling the attack to break clear
    const attackWatts = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.55));
    return {
      targetPower: attackWatts,
      posture: 'drops',
      role: 'attack',
      triggerEmoji: '⚡',
      speech: undefined,
    };
  }

  // Active chase persistence & Team Race squad status:
  const myTeamLeader = rider.raceMode === 'team' ? allRiders.find((r) => r.team === rider.team && r.teamRole === 'leader') : undefined;
  const leaderGroupIdxGlobal = myTeamLeader ? groups.findIndex((g) => g.riderIds.includes(myTeamLeader.id)) : -1;
  const myGroupIdxGlobal = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : 0;

  const teammateAttackingAnywhere = Boolean(
    rider.raceMode === 'team' &&
    rider.team &&
    allRiders.some((r) => r.id !== rider.id && r.team === rider.team && !r.hasFinished && r.targetRole === 'attack')
  );
  const teammateChasingAnywhere = Boolean(
    rider.raceMode === 'team' &&
    rider.team &&
    allRiders.some((r) => r.id !== rider.id && r.team === rider.team && !r.hasFinished && r.targetRole === 'chase')
  );
  const teammateInFrontGroup = Boolean(
    rider.raceMode === 'team' &&
    rider.team &&
    myGroupIdxGlobal > 0 &&
    allRiders.some((r) => {
      if (r.id === rider.id || r.team !== rider.team || r.hasFinished) return false;
      const gIdx = groups.findIndex((g) => g.riderIds.includes(r.id));
      return gIdx !== -1 && gIdx < myGroupIdxGlobal;
    })
  );
  const isLeaderBehindFront = Boolean(
    myTeamLeader &&
    leaderGroupIdxGlobal > 0 &&
    !myTeamLeader.hasFinished
  );
  // In Team Race, teammates stay back when a member is attacking/ahead until final 20% or if leader is behind
  const routeBanners = upcomingBanners ?? activeRoute?.banners ?? [];
  const stageProfile = analyzeStageProfile(activeRoute, routeBanners);
  const groupImmediatelyAhead = myGroupIdxGlobal > 0 ? groups[myGroupIdxGlobal - 1] : undefined;
  const groupAheadIsTeammateBreak = Boolean(
    rider.raceMode === 'team' &&
    rider.team &&
    myGroupIdxGlobal > 0 &&
    groups[0] &&
    groups[0].riderIds.length <= 4 &&
    groups[0].leadDistance - (myGroup?.leadDistance ?? rider.distance) > 15 &&
    groups[0].riderIds.some((id) => {
      const m = allRiders.find((r) => r.id === id);
      return m && m.id !== rider.id && m.team === rider.team;
    })
  );
  const hasRemainingSprintJob =
    rider.stageJob === 'earn-sprint-points' &&
    ((stageProfile.lastSprintKm !== null && distanceKm <= stageProfile.lastSprintKm + 0.15) || distToGoMeters <= 8000);
  const hasRemainingKomJob =
    rider.stageJob === 'earn-kom-points' &&
    stageProfile.lastKomKm !== null &&
    distanceKm <= stageProfile.lastKomKm + 0.15;
  const hasMarkedRivalInGroupAhead = Boolean(
    groupImmediatelyAhead &&
    (rider.stageJob === 'protect-gc' ||
      rider.stageJob === 'protect-sprint' ||
      rider.stageJob === 'protect-kom' ||
      rider.stageJob === 'mark-gc' ||
      rider.stageJob === 'mark-kom') &&
    groupImmediatelyAhead.riderIds.some((id) => {
      const o = allRiders.find((r) => r.id === id);
      return o && isMarkedRivalForJob(rider, o);
    })
  );
  const hasStageJobPackBridgeNeed = Boolean(
    !groupAheadIsTeammateBreak &&
    (hasRemainingSprintJob ||
      hasRemainingKomJob ||
      hasMarkedRivalInGroupAhead ||
      rider.stageJob === 'protect-gc' ||
      rider.stageJob === 'protect-sprint' ||
      rider.stageJob === 'protect-kom' ||
      rider.stageJob === 'gain-gc' ||
      (rider.stageJob === 'win-stage' && (raceProgress >= 0.72 || distToGoMeters <= 7500)))
  );
  const allowTeamBridge = raceProgress >= 0.80 || isLeaderBehindFront || hasStageJobPackBridgeNeed;

  const focusedUserTeammate = allRiders.find(
    (r) => r.isPlayer && r.team === rider.team && !r.hasFinished
  );
  const focusedGroupIdxGlobal = focusedUserTeammate
    ? groups.findIndex((g) => g.riderIds.includes(focusedUserTeammate.id))
    : -1;
  const inGroupPullOrder = Boolean(
    playerTeamOrder === 'chase' &&
    focusedUserTeammate &&
    focusedGroupIdxGlobal !== -1 &&
    focusedGroupIdxGlobal === myGroupIdxGlobal
  );
  const playerOrderedNonChase =
    rider.raceMode === 'team' &&
    rider.teamRole === 'domestique' &&
    Boolean(focusedUserTeammate) &&
    playerTeamOrder &&
    (playerTeamOrder !== 'chase' || inGroupPullOrder);

  const protectedLeaderEarly = getProtectedLeaderForJob(rider, allRiders);
  const isProtectorAheadOfTarget = shouldProtectorDropBack(
    rider,
    protectedLeaderEarly,
    allRiders,
    groups,
    myGroupIdxGlobal,
    isSoloNow,
    distToGoMeters
  );

  if (rider.targetRole === 'chase' && !playerOrderedNonChase && !isProtectorAheadOfTarget && distanceKm < totalDistanceKm - 0.5) {
    // Condition 1: W' balance depleted below 20% or bonked -> abort chase immediately
    if (wPrimeRatio < 0.20 || rider.isBonked) {
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 8.0;
      if (isSoloNow) {
        return {
          targetPower: Math.round(rider.criticalPower * 0.75),
          posture: 'hoods',
          role: 'recover',
          triggerEmoji: '💧',
          speech: "Can't hold this chase pace!",
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '💧',
        speech: "Can't hold this chase pace!",
      };
    }

    const myGroupIdxNow = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : 0;
    const aheadGroup = myGroupIdxNow > 0 ? groups[myGroupIdxNow - 1] : undefined;
    const aheadGroupRiders = aheadGroup
      ? aheadGroup.riderIds
          .map((id) => allRiders.find((r) => r.id === id))
          .filter((r): r is RiderState => !!r && !r.hasFinished)
      : [];
    const healthyAheadGroupRiders = aheadGroupRiders.filter(
      (r) => !r.isBonked && r.targetRole !== 'recover' && r.pacelinePhase !== 'rotating-off'
    );
    const refAheadGroupRiders = healthyAheadGroupRiders.length > 0 ? healthyAheadGroupRiders : aheadGroupRiders;
    const aheadGroupTailDist =
      refAheadGroupRiders.length > 0
        ? Math.min(...refAheadGroupRiders.map((r) => r.distance))
        : (aheadGroup?.leadDistance ?? rider.distance);
    const gapToGroupAheadTail = aheadGroup ? aheadGroupTailDist - rider.distance : 0;
    const isBehindGroupAhead = Boolean(aheadGroup && gapToGroupAheadTail > 4.0);

    const closestNonChasingAheadInGroup = myGroup
      ? myGroup.riderIds
          .map((id) => allRiders.find((r) => r.id === id))
          .filter(
            (r): r is RiderState =>
              !!r &&
              r.id !== rider.id &&
              r.distance > rider.distance &&
              r.targetRole !== 'chase' &&
              r.targetRole !== 'recover' &&
              !r.isBonked
          )
          .sort((a, b) => a.distance - b.distance)[0]
      : undefined;
    const tailGapInGroup = closestNonChasingAheadInGroup
      ? closestNonChasingAheadInGroup.distance - rider.distance
      : 0;
    const groupCruiseSpeed = myGroup?.avgSpeed ?? closestNonChasingAheadInGroup?.speed ?? rider.speed;
    const excessOverGroup = rider.speed - groupCruiseSpeed;
    const stillBridgingTailInsideGroup = Boolean(
      closestNonChasingAheadInGroup &&
        (tailGapInGroup > 7.5 || (tailGapInGroup > 5.0 && excessOverGroup > 0.55))
    );

    // Opponents ahead who genuinely keep a chase alive: active attackers, or solo/separate breakaway riders ahead
    // (once within 8.5m of the target group's tail, non-attacking members inside that group are already caught).
    const activeTargetsAhead = allRiders.filter((r) => {
      if (r.id === rider.id || r.distance <= rider.distance) return false;
      if (r.team && r.team === rider.team) return false;
      const inCurrentGroup = myGroup ? myGroup.riderIds.includes(r.id) : false;
      const isAlreadyCaughtPackMember = Boolean(
        aheadGroup && aheadGroup.riderIds.includes(r.id) && gapToGroupAheadTail <= 8.5
      );
      const isActivelyAttacking =
        r.targetRole === 'attack' ||
        (r.targetRole !== 'draft' && r.targetRole !== 'pull' && r.power > r.criticalPower * 1.40);
      const isThreat = rider.raceMode === 'team' && rider.teamRole === 'domestique' ? true : isDangerousAttacker(r);
      return isThreat && (isActivelyAttacking || (!inCurrentGroup && !isAlreadyCaughtPackMember && r.distance - rider.distance <= 100));
    });

    const isGoalReached = !isBehindGroupAhead && !stillBridgingTailInsideGroup && activeTargetsAhead.length === 0;

    if (isGoalReached) {
      // Attack was neutralized or group ahead's tail was caught -> switch cleanly to group draft!
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 8.0;
      rider.roleCooldown = 18.0;
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '🎯',
        speech: 'Caught them!',
      };
    }

    if (stillBridgingTailInsideGroup && !isBehindGroupAhead && activeTargetsAhead.length === 0) {
      const followTail = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      let closingInsideWatts: number;
      if (excessOverGroup > 0.75) {
        closingInsideWatts = Math.round(rider.criticalPower * 0.45);
      } else if (excessOverGroup > 0.45) {
        closingInsideWatts = Math.min(followTail.calculatedWatts, Math.round(rider.criticalPower * 0.80));
      } else {
        closingInsideWatts = Math.min(
          Math.round(rider.criticalPower * 1.18),
          Math.max(followTail.calculatedWatts, Math.round(rider.criticalPower * 1.04))
        );
      }
      return {
        targetPower: closingInsideWatts,
        posture: excessOverGroup > 0.45 ? 'hoods' : 'drops',
        role: 'chase',
        triggerEmoji: '🎯',
      };
    }

    const stillCommitted = (rider.chaseCommitTimer ?? 0) > 0;
    if (stillCommitted || isBehindGroupAhead || activeTargetsAhead.length > 0) {
      const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
      return {
        targetPower: chaseEval.calculatedWatts,
        posture: chaseEval.calculatedWatts < rider.criticalPower * 0.90 ? 'hoods' : 'drops',
        role: 'chase',
        triggerEmoji: '🎯',
        speech: undefined,
      };
    }
  }

  const isSolo = myGroup ? myGroup.riderIds.length === 1 : true;

  let targetPower = rider.criticalPower * 0.82;
  let posture: AeroPosture = 'hoods';
  let role: TacticalRole = 'auto';
  let triggerEmoji: string | undefined;
  let speech: string | undefined;

  // 1. Extreme Descent: Super-Tuck! (steep descent gradient or sector s4)
  const isExtremeDescent = sector.avgGradient < -0.045 || sector.id === 's4';
  if (isExtremeDescent) {
    posture = 'super-tuck';
    targetPower = Math.min(180, rider.criticalPower * 0.50);
    role = 'super-tuck';
    return { targetPower, posture, role };
  }

  // 2. Final Kilometer & Dynamic W'-Based Sprint Finish
  const isSprinterPhenotype = rider.archetype === 'sprinter' || hasPhenotype(rider, 'sprinter');
  const isLeadoutOrRouleur =
    hasPhenotype(rider, 'lead-out') ||
    hasPhenotype(rider, 'rouleur') ||
    hasPhenotype(rider, 'time trialist') ||
    rider.archetype === 'rouleur';

  if (distToGoMeters <= 1200) {
    // Calculate personal sprint launch distance (150m - 350m) from remaining W' balance
    const sprintExcessWatts = Math.max(200, rider.maxSprintPower - rider.criticalPower);
    const sustainableSprintSec = Math.max(8, Math.min(22, (rider.wPrimeBal * 0.85) / sprintExcessWatts));
    const sprintSpeedMps = Math.max(14, rider.speed || 15);
    const launchDistMeters = Math.max(150, Math.min(350, sustainableSprintSec * sprintSpeedMps));

    if (distToGoMeters <= launchDistMeters || (distToGoMeters <= 600 && rider.targetRole === 'attack')) {
      posture = 'standing';
      targetPower = isSprinterPhenotype || hasPhenotype(rider, 'puncheur') || hasPhenotype(rider, 'lead-out') || hasPhenotype(rider, 'track')
        ? calculateSprintPower(rider)
        : Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.50));
      role = 'attack';
      triggerEmoji = '⚡';
      speech = 'FULL SPRINT!';
      return { targetPower, posture, role, triggerEmoji, speech };
    }

    // If an early-sprint reaction timer is counting down, tick it and launch when ready
    if (distToGoMeters <= 600 && rider.sprintReactionDelay !== undefined) {
      rider.sprintReactionDelay -= dtSeconds;
      if (rider.sprintReactionDelay <= 0) {
        rider.sprintReactionDelay = undefined;
        return {
          targetPower: calculateSprintPower(rider),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Responding to the jump!',
        };
      }
    }

    // Within 600m: if another nearby rider (within 30m) launches a sprint, roll 50/50 once to react early (1-3s delay)
    const someoneSprintingNearby =
      distToGoMeters <= 600 &&
      allRiders.some(
        (other) =>
          other.id !== rider.id &&
          !other.hasFinished &&
          Math.abs(other.distance - rider.distance) <= 30 &&
          (other.targetRole === 'attack' || other.power >= other.criticalPower * 1.6)
      );

    if (someoneSprintingNearby && !rider.sprintReactionRolled) {
      rider.sprintReactionRolled = true;
      if (Math.random() < 0.5) {
        rider.sprintReactionDelay = 1.0 + Math.random() * 2.0;
      }
    }

    // Before personal launch window:
    if (isSprinterPhenotype) {
      // Sprinters stay tucked in the draft until their W' launch window
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    if (isLeadoutOrRouleur && wPrimeRatio >= 0.25) {
      // Lead-outs and rouleurs drive hard TT efforts scaled by remaining W'
      const ttFactor = 1.10 + 0.15 * wPrimeRatio;
      return {
        targetPower: Math.round(rider.criticalPower * ttFactor),
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '💨',
      };
    }

    // Non-sprinters (e.g. puncheurs/opportunists) may launch an early flyer from 350m-600m if >= 60% W'
    if (distToGoMeters <= 600 && wPrimeRatio >= 0.60 && Math.random() < Math.min(0.20, 0.04 * dtSeconds)) {
      return {
        targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.45)),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'Early flyer!',
      };
    }
  }

  // 2a. PROTECTOR SAFETY RULE (highest priority outside final 800m):
  // If assigned 'protect-leader', 'protect-secondary', or 'protect-third' and still ahead
  // of the front riders of the protected leader's group, drop back at Zone 1 (~60% CP) until
  // cleanly inside the pack behind — overrides Team Orders.
  const myTeamLeaderSafe = allRiders.find((r) => r.team === rider.team && r.teamRole === 'leader');
  const protectedLeader = getProtectedLeaderForJob(rider, allRiders);
  const protectedGroupIdx = protectedLeader
    ? groups.findIndex((g) => g.riderIds.includes(protectedLeader.id))
    : -1;

  if (
    protectedLeader &&
    shouldProtectorDropBack(
      rider,
      protectedLeader,
      allRiders,
      groups,
      myGroupIdxGlobal,
      isSolo,
      distToGoMeters
    )
  ) {
    rider.pacelineLaneTarget = pickClearLaneOffset(rider, [0.55, 0.72, 0.38], allRiders);
    rider.chaseCommitTimer = 0;
    const targetGrpSpeed =
      protectedGroupIdx !== -1 ? groups[protectedGroupIdx]?.avgSpeed ?? protectedLeader.speed : protectedLeader.speed;
    const dropFactor = rider.speed > targetGrpSpeed + 2.5 ? 0.45 : 0.60;
    return {
      targetPower: Math.round(rider.criticalPower * dropFactor),
      posture: 'hoods',
      role: 'recover',
      triggerEmoji: '🛡️',
      speech: `Dropping at Z1 to protect ${protectedLeader.name.split(' ').slice(-1)[0]}!`,
    };
  }

  if (rider.targetRole === 'recover' && (rider.pacelineLaneTarget ?? 0) >= 0.35) {
    if (canSafelyMergeToCenter(rider, allRiders)) {
      rider.pacelineLaneTarget = 0.0;
    }
  }

  // 2b. TEAM RACE MODE: Domestique AI (deferential to team leader & assigned stageJob)
  if (rider.raceMode === 'team' && rider.teamRole === 'domestique' && !isSolo && myGroup) {
    const myLeader = myTeamLeaderSafe;
    const leaderGroupIdx = myLeader ? groups.findIndex((g) => g.riderIds.includes(myLeader.id)) : -1;
    const myGroupIdx = groups.findIndex((g) => g.id === myGroup.id);

    const opponentAttackingInGroup = myGroup.riderIds.some((id) => {
      const other = allRiders.find((r) => r.id === id);
      return other && other.team !== rider.team && other.targetRole === 'attack';
    });
    const teammateChasing = allRiders.some(
      (r) => r.id !== rider.id && r.team === rider.team && r.targetRole === 'chase'
    );

    const focusedGroupIdx = focusedUserTeammate
      ? groups.findIndex((g) => g.riderIds.includes(focusedUserTeammate.id))
      : -1;
    const sharesGroupWithFocusedPlayer = Boolean(
      focusedUserTeammate && focusedGroupIdx !== -1 && myGroupIdx === focusedGroupIdx
    );

    const myGroupRiders = myGroup.riderIds
      .map((id) => allRiders.find((r) => r.id === id))
      .filter((r): r is RiderState => !!r);
    const isLargePack = isTeamPelotonGroup(myGroupRiders);
    const controllingPacerIds = isLargePack
      ? getDesignatedControllingPacerIdsForGroup(myGroup, allRiders, groups)
      : new Set<string>();
    const isDesignatedPacer = controllingPacerIds.has(rider.id);

    // Helper for positioning a protecting domestique right alongside their protected leader in-pack
    // without Z1 braking, shoulder swinging, or surging past the front of the pack.
    const computeProtectorEscortDecision = (targetLeader: RiderState) => {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      const signedGap = rider.distance - targetLeader.distance;
      const groupAvgSpeed = myGroup.avgSpeed || targetLeader.speed || rider.speed;
      const isAtPackNose = rider.distance >= myGroup.leadDistance - 3.0;
      rider.pacelineLaneTarget = pickClearLaneOffset(
        rider,
        [-0.25, 0.25, -0.42],
        myGroupRiders
      );

      let escortWatts = draftEval.calculatedWatts;
      if (signedGap > 1.5) {
        // Slightly ahead of protected leader inside same group: ease gently inside corridor
        // while staying near group speed so trailing wheels never stack up or split.
        if (rider.speed < groupAvgSpeed - 0.35) {
          escortWatts = Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90));
        } else {
          const softEaseRatio = signedGap > 4.5 ? 0.88 : 0.94;
          escortWatts = Math.max(
            Math.round(rider.criticalPower * 0.78),
            Math.round(Math.min(draftEval.calculatedWatts, rider.criticalPower * 0.92) * softEaseRatio)
          );
        }
      } else if (signedGap < -3.0) {
        const leaderSurging =
          targetLeader.targetRole === 'attack' ||
          targetLeader.power > targetLeader.criticalPower * 1.25;
        if (!leaderSurging && (isAtPackNose || rider.speed > groupAvgSpeed + 0.45)) {
          escortWatts = Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.92));
        } else {
          const maxMoveUpCap = leaderSurging
            ? Math.round(rider.criticalPower * 1.04)
            : Math.min(Math.round(rider.criticalPower * 0.95), Math.max(draftEval.calculatedWatts + 28, Math.round(rider.criticalPower * 0.86)));
          const catchupBonus = Math.min(leaderSurging ? 44 : 24, (-signedGap - 3.0) * (leaderSurging ? 6.0 : 4.0));
          escortWatts = Math.min(
            maxMoveUpCap,
            Math.round(Math.max(draftEval.calculatedWatts, targetLeader.power * 0.92) + catchupBonus)
          );
        }
      }

      return {
        targetPower: escortWatts,
        posture: 'hoods' as AeroPosture,
        role: 'draft' as TacticalRole,
      };
    };

    // SECOND-HALF RACE DOMESTIQUE RULES (raceProgress >= 0.50):
    // 1. If their leader is in Group 1 while the domestique is behind, do NOT follow into breakaways — sit in.
    // 2. If their leader is in Group 2 or worse and the domestique is further behind (under passive/sit-in or separate group),
    //    bridge up to help once >= 60s have passed since leader dropped from Group 1 (or immediately if leader was never in Group 1).
    const secondHalfLeader = protectedLeader ?? myLeader;
    const secondHalfLeaderGrpIdx = secondHalfLeader
      ? groups.findIndex((g) => g.riderIds.includes(secondHalfLeader.id))
      : -1;

    if (
      raceProgress >= 0.50 &&
      secondHalfLeader &&
      !secondHalfLeader.hasFinished &&
      secondHalfLeaderGrpIdx !== -1 &&
      myGroupIdx > secondHalfLeaderGrpIdx &&
      (!sharesGroupWithFocusedPlayer || !playerTeamOrder || playerTeamOrder === 'sit-in')
    ) {
      if (secondHalfLeaderGrpIdx === 0) {
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        return {
          targetPower: draftEval.calculatedWatts,
          posture: 'hoods',
          role: 'draft',
        };
      }

      const leaderReadyForRescue =
        !secondHalfLeader.wasInGroup1 || (secondHalfLeader.outsideGroup1Seconds ?? 0) >= 60.0;
      if (
        leaderReadyForRescue &&
        !rider.isBonked &&
        wPrimeRatio >= 0.35 &&
        !teammateChasing &&
        (!rider.chaseCooldown || rider.chaseCooldown <= 0)
      ) {
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🛡️',
          speech: 'Bridging back to help leader!',
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // Player Team Orders (applies when domestique shares a group with the focused user teammate)
    if (sharesGroupWithFocusedPlayer && playerTeamOrder && focusedUserTeammate) {
      if (playerTeamOrder === 'sit-in') {
        rider.isPullOrderRecovering = false;
        if (protectedLeader && protectedGroupIdx === myGroupIdx) {
          return computeProtectorEscortDecision(protectedLeader);
        }
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        return {
          targetPower: draftEval.calculatedWatts,
          posture: 'hoods',
          role: 'draft',
        };
      }
      if (playerTeamOrder === 'chase') {
        // 'Lead Out' Team Order: strongest domestique (prioritizing Lead-out phenotype)
        // forms a short 1-2 rider train ahead of the primary or sprint leader at hard pace
        // while tightly regulating speed/gap so the leader remains in their draft.
        if (rider.isBonked || wPrimeRatio < 0.20) {
          rider.isPullOrderRecovering = true;
        } else if (wPrimeRatio >= 0.30) {
          rider.isPullOrderRecovering = false;
        }

        const leadOutTarget =
          getLeadOutTargetLeader({
            teamName: rider.team,
            groupRiders: myGroupRiders,
            focusedUserTeammate,
            upcomingBanners: routeBanners,
            totalDistanceKm,
          }) || focusedUserTeammate;

        const trainRiders = getLeadOutTrainRiders(rider.team, myGroupRiders, 2);
        const trainIdx = trainRiders.findIndex((m) => m.id === rider.id);

        const computeDraftKeepingLeadOutWatts = (
          anchor: RiderState,
          maxDraftGapM: number,
          hardRatio: number
        ): number => {
          const hardWatts = Math.round(rider.criticalPower * hardRatio);
          const gapAhead = rider.distance - anchor.distance;
          const speedLead = (rider.speed || 0) - (anchor.speed || 0);
          const anchorSpeed = anchor.speed || rider.speed || 10.0;

          let cappedTargetSpeed: number | null = null;
          if (gapAhead > maxDraftGapM + 0.9) {
            cappedTargetSpeed = Math.max(4.0, anchorSpeed - 0.35);
          } else if (gapAhead > maxDraftGapM || (gapAhead > maxDraftGapM - 0.55 && speedLead > 0.32)) {
            cappedTargetSpeed = Math.max(4.0, anchorSpeed + 0.06);
          } else if (speedLead > 0.55) {
            cappedTargetSpeed = Math.max(4.0, anchorSpeed + 0.30);
          }

          if (cappedTargetSpeed === null) {
            return hardWatts;
          }

          const speedMatch = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed || cappedTargetSpeed,
            leaderSpeedMps: cappedTargetSpeed,
            gapMeters: BIKE_LENGTH + 0.65,
            targetGapMeters: BIKE_LENGTH + 0.65,
            isPackDraftMode: false,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: 'drops',
            criticalPower: rider.criticalPower || 300,
            wPrimeBal: rider.wPrimeBal ?? 15000,
            isBonked: !!rider.isBonked,
          });
          const isDescent = (rider.currentGradient || 0) < -0.015;
          const floorWatts = isDescent ? 0 : Math.round(rider.criticalPower * 0.52);
          return Math.min(hardWatts, Math.max(floorWatts, speedMatch.targetWatts));
        };

        const blockerAheadInCenter = myGroupRiders.some(
          (m) =>
            m.id !== rider.id &&
            !(m.team === rider.team && m.teamRole === 'domestique' && !m.isPlayer) &&
            Math.abs(m.laneOffset ?? 0) < 0.25 &&
            m.distance > rider.distance + 0.1 &&
            m.distance - rider.distance <= 2.4
        );
        const leadOutHardRatio = distToGoMeters <= 3000 ? 1.16 : 1.14;

        if (trainIdx === 1) {
          // 2nd train rider breaks wind just ahead of the primary Lead-Out pilot (trainRiders[0])
          const pilot = trainRiders[0];
          const gapAheadOfPilot = rider.distance - pilot.distance;
          const gapAheadOfLeader = rider.distance - leadOutTarget.distance;
          rider.pacelinePhase = 'pulling';

          if (
            gapAheadOfLeader < 2.2 ||
            gapAheadOfPilot < 1.3 ||
            (rider.distance < myGroup.leadDistance - 1.8 && blockerAheadInCenter)
          ) {
            rider.pacelineLaneTarget = pickClearLaneOffset(
              rider,
              [-0.38, -0.62, -0.82],
              myGroupRiders
            );
          } else if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTarget = 0.0;
          }

          const wattsForPilot = computeDraftKeepingLeadOutWatts(pilot, 2.8, leadOutHardRatio);
          const wattsForLeader = computeDraftKeepingLeadOutWatts(leadOutTarget, 5.2, leadOutHardRatio);
          return {
            targetPower: Math.min(wattsForPilot, wattsForLeader),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🔥',
          };
        }

        if (trainIdx === 0) {
          // Primary Lead-Out specialist / strongest domestique directly ahead of the leader
          const windbreaker = trainRiders[1];
          const windbreakerActiveAhead = Boolean(
            windbreaker &&
              windbreaker.targetRole === 'pull' &&
              windbreaker.distance >= rider.distance + 1.1 &&
              windbreaker.distance - rider.distance <= 5.5
          );
          const gapAheadOfLeader = rider.distance - leadOutTarget.distance;

          if (gapAheadOfLeader < 1.8 || (rider.distance < myGroup.leadDistance - 1.8 && blockerAheadInCenter && !windbreakerActiveAhead)) {
            rider.pacelineLaneTarget = pickClearLaneOffset(
              rider,
              [-0.38, -0.62, -0.82],
              myGroupRiders
            );
          } else if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTarget = 0.0;
          }

          if (windbreakerActiveAhead && windbreaker) {
            // Tuck directly behind windbreaker while shielding the leader in prime draft
            rider.pacelinePhase = 'following';
            const followWindbreaker = calculateDraftFollowWattage({
              followerSpeedMps: rider.speed || windbreaker.speed,
              leaderSpeedMps: windbreaker.speed,
              gapMeters: windbreaker.distance - rider.distance,
              totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
              gradient: rider.currentGradient || 0,
              cdaBase: rider.cdaBase || 0.31,
              draftReduction: rider.draftBenefit || 0,
              posture: 'drops',
              criticalPower: rider.criticalPower || 300,
              wPrimeBal: rider.wPrimeBal ?? 15000,
              isBonked: !!rider.isBonked,
              targetGapMeters: BIKE_LENGTH + 0.45,
            });
            const leaderDraftCap = computeDraftKeepingLeadOutWatts(leadOutTarget, 3.0, 1.10);
            return {
              targetPower: Math.min(followWindbreaker.targetWatts, leaderDraftCap),
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🔥',
            };
          }

          // Solo pilot in 1-man train (or before windbreaker arrives): hard Lead-Out pace keeping leader in draft
          rider.pacelinePhase = 'pulling';
          return {
            targetPower: computeDraftKeepingLeadOutWatts(leadOutTarget, 3.0, leadOutHardRatio),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🔥',
          };
        }

        // Recovering (< 20% -> >= 30% W') OR reserve domestique outside the 2-rider short train:
        // Recover along shoulder if ahead of train/leader, otherwise sit calmly in draft.
        rider.pacelinePhase = 'following';
        const dropAnchor = trainRiders[0] || leadOutTarget;
        if (rider.isPullOrderRecovering && rider.distance > dropAnchor.distance - 3.0) {
          rider.pacelineLaneTarget = pickClearLaneOffset(
            rider,
            [0.55, 0.72, 0.38],
            myGroupRiders
          );
          return {
            targetPower: Math.round(rider.criticalPower * 0.78),
            posture: 'hoods',
            role: 'draft',
            triggerEmoji: '💧',
          };
        }
        if (canSafelyMergeToCenter(rider, myGroupRiders)) {
          rider.pacelineLaneTarget = 0.0;
        }
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        const capRatio = rider.isPullOrderRecovering ? 0.92 : 0.98;
        return {
          targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * capRatio)),
          posture: 'hoods',
          role: 'draft',
          triggerEmoji: rider.isPullOrderRecovering ? '💧' : undefined,
        };
      }
      if (playerTeamOrder === 'break' && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
        const anyTeammateAttackingOrChasing = allRiders.some(
          (r) =>
            r.id !== rider.id &&
            r.team === rider.team &&
            r.teamRole === 'domestique' &&
            (r.targetRole === 'attack' || r.targetRole === 'chase')
        );
        const breakPriorityScore = (m: RiderState): number => {
          if (m.stageJob === 'breakaway') return 1000;
          if (m.stageJob === 'go-for-win') return 500;
          if (hasPhenotype(m, 'breakaway') || m.isTeamAttacker) return 350;
          if (
            m.stageJob === 'mark-gc' ||
            m.stageJob === 'mark-kom' ||
            hasPhenotype(m, 'rouleur') ||
            hasPhenotype(m, 'puncheur') ||
            hasPhenotype(m, 'classics')
          ) {
            return 200;
          }
          return 0;
        };
        const teamMatesInGroup = myGroupRiders.filter((r) => {
          if (r.team !== rider.team || r.teamRole !== 'domestique' || r.isPlayer || r.isBonked) return false;
          if (r.attackCooldown && r.attackCooldown > 0) return false;
          const rW = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
          return rW >= 0.45;
        });
        const designatedBreaker = [...teamMatesInGroup].sort(
          (a, b) =>
            breakPriorityScore(b) - breakPriorityScore(a) ||
            b.wPrimeBal - a.wPrimeBal ||
            a.bib - b.bib
        )[0];

        if (!anyTeammateAttackingOrChasing && designatedBreaker && designatedBreaker.id === rider.id) {
          const canBridgeBreakAhead =
            myGroupIdx > 0 &&
            groups[0] &&
            groups[0].riderIds.length <= 6 &&
            !groupAheadIsTeammateBreak &&
            groups[0].leadDistance - rider.distance > 18 &&
            groups[0].leadDistance - rider.distance <= 400;

          if (canBridgeBreakAhead && wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
            rider.chaseCommitTimer = 10.0;
            const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
            return {
              targetPower: chaseEval.calculatedWatts,
              posture: 'drops',
              role: 'chase',
              triggerEmoji: '⚡',
              speech: 'Bridging to the breakaway!',
            };
          }
          if (wPrimeRatio >= 0.60) {
            rider.attackCooldown = 45.0;
            return {
              targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.45)),
              posture: 'drops',
              role: 'attack',
              triggerEmoji: '⚡',
              speech: 'Launching team breakaway!',
            };
          }
        }
      }
      // Player commanded 'work' ('Pace'): treated like Rotate & Pull for teams.
      // Domestiques participate in the group paceline rotation alongside any AI Pace teams,
      // rotating off after their pull turn behind the active Pace workers and taking turns on the front.
      if (playerTeamOrder === 'work') {
        if (wPrimeRatio < 0.15 || rider.isBonked) {
          rider.pacelinePhase = 'following';
          if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTarget = 0.0;
          }
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          return {
            targetPower: draftEval.calculatedWatts,
            posture: 'hoods',
            role: 'draft',
            triggerEmoji: '💧',
          };
        }

        // Preserve 'rotating-off' phase so updateGroupPacelines drops the rider smoothly along shoulder
        // behind the last active Pace worker without collapsing into sit-in tail drop.
        if (rider.pacelinePhase === 'rotating-off') {
          const dropEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: dropEval.calculatedWatts,
            posture: 'hoods',
            role: 'pull',
            triggerEmoji: '↩️',
          };
        }

        const pState = myGroup.pacelineState;
        const activeFrontPuller = pState?.activePullerId
          ? myGroupRiders.find((m) => m.id === pState.activePullerId)
          : undefined;
        const isActivePacePuller =
          !pState ||
          pState.activePullerId === rider.id ||
          rider.pacelinePhase === 'pulling';

        if (!isActivePacePuller) {
          // Queued in Pace rotation behind current front puller (teammate or AI Pace team):
          // slide up around sit-in traffic if far back (> 6m behind active front puller), otherwise draft in queue.
          const gapBehindPaceFront = activeFrontPuller
            ? activeFrontPuller.distance - rider.distance
            : 0;
          const nonPaceBlockerAhead = myGroupRiders.some(
            (m) =>
              m.id !== rider.id &&
              m.targetRole !== 'pull' &&
              Math.abs(m.laneOffset ?? 0) < 0.25 &&
              m.distance > rider.distance + 0.1 &&
              m.distance - rider.distance <= 2.4
          );
          if (gapBehindPaceFront > 6.0 && nonPaceBlockerAhead) {
            rider.pacelineLaneTarget = pickClearLaneOffset(
              rider,
              [-0.38, -0.62, -0.82],
              myGroupRiders
            );
            const catchPaceWatts = Math.min(
              Math.round(rider.criticalPower * 1.00),
              Math.max(
                Math.round(rider.criticalPower * 0.90),
                Math.round((activeFrontPuller?.power || rider.criticalPower * 0.85) + 15)
              )
            );
            return {
              targetPower: catchPaceWatts,
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🚴',
            };
          }
          if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTarget = 0.0;
          }
          const queuePullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: queuePullEval.calculatedWatts,
            posture: 'hoods',
            role: 'pull',
          };
        }

        const gapAheadOfFocused = rider.distance - focusedUserTeammate.distance;
        const workMatesAhead = myGroupRiders
          .filter(
            (m) =>
              m.team === rider.team &&
              m.teamRole === 'domestique' &&
              !m.isPlayer &&
              !m.isBonked &&
              m.distance >= focusedUserTeammate.distance + 1.8
          )
          .sort((a, b) => a.distance - b.distance);
        const aheadIdx = Math.max(0, workMatesAhead.findIndex((m) => m.id === rider.id));
        const desiredMaxGap = 2.4 + Math.min(2, aheadIdx) * 2.2;

        const blockerInCenter = myGroupRiders.some(
          (m) =>
            m.id !== rider.id &&
            !(m.team === rider.team && m.teamRole === 'domestique' && !m.isPlayer) &&
            Math.abs(m.laneOffset ?? 0) < 0.25 &&
            m.distance > rider.distance + 0.1 &&
            m.distance - rider.distance <= 2.4
        );

        if (gapAheadOfFocused < 1.8 || (gapAheadOfFocused < desiredMaxGap - 0.5 && blockerInCenter)) {
          rider.pacelineLaneTarget = pickClearLaneOffset(
            rider,
            [-0.38, -0.62, -0.82],
            myGroupRiders
          );
          rider.pacelinePhase = 'pulling';
          const advanceWatts = Math.min(
            Math.round(rider.criticalPower * 1.02),
            Math.max(
              Math.round(rider.criticalPower * 0.94),
              Math.round((focusedUserTeammate.power || rider.criticalPower * 0.85) + 25)
            )
          );
          return {
            targetPower: advanceWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🚴',
          };
        }

        if (canSafelyMergeToCenter(rider, myGroupRiders)) {
          rider.pacelineLaneTarget = 0.0;
        }
        rider.pacelinePhase = 'pulling';
        const isChasingBreak =
          myGroupIdx > 0 &&
          groups[myGroupIdx - 1] &&
          groups[myGroupIdx - 1].leadDistance - rider.distance > 18;
        const isClimbSector = rider.currentGradient > 0.04;
        const baseTrainRatio = isChasingBreak ? 0.98 : isClimbSector ? 0.98 : 0.93;
        let trainWatts = Math.round(rider.criticalPower * baseTrainRatio);

        if (gapAheadOfFocused > 8.0 || gapAheadOfFocused > desiredMaxGap + 3.2) {
          const leaderSpeed = focusedUserTeammate.speed || rider.speed;
          const speedPenalty = rider.speed > leaderSpeed + 0.3 ? 0.74 : 0.83;
          trainWatts = Math.min(trainWatts, Math.round(rider.criticalPower * speedPenalty));
        } else if (gapAheadOfFocused > desiredMaxGap + 1.2) {
          trainWatts = Math.round(trainWatts * 0.92);
        }

        const regulatedWork = calculateRegulatedPullWattage({
          rider,
          basePullWatts: trainWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: 0.52,
        });

        return {
          targetPower: regulatedWork.targetWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
    }

    // If a domestique accidentally stepped just ahead of focused leader's group (<= 35m)
    // during Sit-In / Control / Pull orders, wait gently rather than riding off solo.
    if (
      !sharesGroupWithFocusedPlayer &&
      focusedUserTeammate &&
      focusedUserTeammate.team === rider.team &&
      focusedGroupIdx > myGroupIdx &&
      (playerTeamOrder === 'work' || playerTeamOrder === 'chase' || playerTeamOrder === 'sit-in') &&
      rider.distance - focusedUserTeammate.distance <= 35.0
    ) {
      const targetAnchorSpeed = Math.max(
        4.0,
        (groups[focusedGroupIdx]?.avgSpeed ?? focusedUserTeammate.speed) - 0.35
      );
      const easeEval = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed || targetAnchorSpeed,
        leaderSpeedMps: targetAnchorSpeed,
        gapMeters: BIKE_LENGTH + 0.65,
        targetGapMeters: BIKE_LENGTH + 0.65,
        isPackDraftMode: false,
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.31,
        draftReduction: rider.draftBenefit || 0,
        posture: 'hoods',
        criticalPower: rider.criticalPower || 300,
        wPrimeBal: rider.wPrimeBal ?? 15000,
        isBonked: !!rider.isBonked,
      });
      const waitWatts =
        (rider.currentGradient || 0) < -0.015
          ? easeEval.targetWatts
          : Math.min(Math.round(rider.criticalPower * 0.72), Math.max(Math.round(rider.criticalPower * 0.48), easeEval.targetWatts));
      return {
        targetPower: waitWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // --- Stage-Job Specific Domestique Behaviors ---
    // JOB 1: 'protect-leader', 'protect-secondary', or 'protect-third'
    if (
      rider.stageJob === 'protect-leader' ||
      rider.stageJob === 'protect-secondary' ||
      rider.stageJob === 'protect-third'
    ) {
      if (protectedLeader && !protectedLeader.hasFinished) {
        // Behind leader's group (first half) -> bridge back if carrying W' reserves
        if (protectedGroupIdx !== -1 && myGroupIdx > protectedGroupIdx) {
          if (wPrimeRatio >= 0.45 && !teammateChasing && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
            rider.chaseCommitTimer = 10.0;
            const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
            return {
              targetPower: chaseEval.calculatedWatts,
              posture: 'drops',
              role: 'chase',
              triggerEmoji: '🛡️',
            };
          }
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          return {
            targetPower: draftEval.calculatedWatts,
            posture: 'hoods',
            role: 'draft',
          };
        }

        // Same group as protected leader: stay tucked beside them quietly (unless elected as a fallback controlling pacer)
        if (protectedGroupIdx === myGroupIdx) {
          if (isLargePack && isDesignatedPacer && wPrimeRatio >= 0.25) {
            const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
            return {
              targetPower: pullEval.calculatedWatts,
              posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
              role: 'pull',
              triggerEmoji: '🚴',
            };
          }
          return computeProtectorEscortDecision(protectedLeader);
        }
      }
    }

    // JOB 2: 'breakaway' (seek breakaways after rollout, work together in small escapes)
    if (rider.stageJob === 'breakaway') {
      const breakAlreadyEstablishedUpRoad =
        groups.length >= 2 &&
        groups[0].riderIds.length >= 2 &&
        groups[0].riderIds.length <= 5 &&
        myGroupIdx > 0 &&
        groups[0].leadDistance - rider.distance > 60;

      if (
        distanceKm >= 3.0 &&
        raceProgress >= 0.06 &&
        raceProgress <= 0.72 &&
        !breakAlreadyEstablishedUpRoad &&
        myGroup.riderIds.length > 4 &&
        !teammateAttackingAnywhere &&
        !teammateInFrontGroup &&
        wPrimeRatio >= 0.65 &&
        (!rider.attackCooldown || rider.attackCooldown <= 0)
      ) {
        rider.attackCooldown = 65.0;
        return {
          targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
          posture: 'drops',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Jumping into the breakaway!',
        };
      }
      if (myGroup.riderIds.length <= 6 && !rider.isBonked && wPrimeRatio >= 0.22) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🤝',
        };
      }
      if (isLargePack && isDesignatedPacer && !rider.isBonked && wPrimeRatio >= 0.22) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // JOB 3: 'mark-gc' or 'mark-kom' (shadow direct contenders, bridge to them, sit on once in their break)
    if (rider.stageJob === 'mark-gc' || rider.stageJob === 'mark-kom') {
      const markedAttackingInGroup = myGroup.riderIds.some((id) => {
        const other = allRiders.find((r) => r.id === id);
        return (
          other &&
          isMarkedRivalForJob(rider, other) &&
          (other.targetRole === 'attack' ||
            (other.targetRole !== 'draft' && other.targetRole !== 'pull' && other.power > other.criticalPower * 1.38))
        );
      });
      const markedAheadClose = allRiders.find((other) => {
        if (!isMarkedRivalForJob(rider, other)) return false;
        const gIdx = groups.findIndex((g) => g.riderIds.includes(other.id));
        const gap = other.distance - rider.distance;
        return gIdx !== -1 && gIdx < myGroupIdx && gap > 0 && gap <= 160;
      });

      if ((markedAttackingInGroup || markedAheadClose) && wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
          speech: 'Marking contender move!',
        };
      }

      // Already sitting in a front break alongside marked contenders -> sit on / refuse to pull
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // JOB 4: 'go-for-win' (save matches early/mid, contest late stage moves & finish sprint)
    if (rider.stageJob === 'go-for-win') {
      const isLatePhase = raceProgress >= 0.72 || distToGoMeters <= 8000;
      if (!isLatePhase && isLargePack && isDesignatedPacer && !rider.isBonked && wPrimeRatio >= 0.25) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
      if (isLatePhase && wPrimeRatio >= 0.65 && (!rider.attackCooldown || rider.attackCooldown <= 0) && Math.random() < Math.min(0.22, 0.025 * dtSeconds)) {
        rider.attackCooldown = 50.0;
        return {
          targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
          posture: 'drops',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Going for the stage win!',
        };
      }
      if (myGroupIdx > 0 && isLatePhase && wPrimeRatio >= 0.55 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // Legacy / Unspecified Domestique AI (preserves backwards compatibility when stageJob is not set):
    // AI Team Designated Attacker: launch rare opportunistic breakaway moves only after quiet 25% rollout
    // and only if no teammate is already attacking, chasing, or up the road
    if (
      !rider.isUserTeam &&
      !myLeader?.isPlayer &&
      rider.isTeamAttacker &&
      (rider.teamAttacksRemaining ?? 0) > 0 &&
      !isQuietOpening &&
      distanceKm >= 3.5 &&
      !teammateAttackingAnywhere &&
      !teammateChasingAnywhere &&
      !teammateInFrontGroup &&
      (!rider.attackCooldown || rider.attackCooldown <= 0) &&
      wPrimeRatio >= 0.78 &&
      Math.random() < Math.min(0.12, 0.006 * dtSeconds)
    ) {
      rider.teamAttacksRemaining = (rider.teamAttacksRemaining ?? 1) - 1;
      rider.attackCooldown = 90.0;
      return {
        targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.40)),
        posture: 'drops',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'Testing the peloton!',
      };
    }

    // A) Domestique in a group AHEAD of their leader's group:
    // Do not work (sit in / draft), EXCEPT chase opponent attacks in their group (unless teammate already chasing/attacking)
    if (leaderGroupIdx !== -1 && myGroupIdx < leaderGroupIdx) {
      if (opponentAttackingInGroup && !teammateChasing && !teammateAttackingAnywhere && wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // B) Domestique in a group BEHIND their leader's group:
    // First-half legacy fallback sits in; second-half rules above govern G1 sit-in vs G2+ bridge.
    if (leaderGroupIdx !== -1 && myGroupIdx > leaderGroupIdx) {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // C) Domestique in the SAME group as their leader:
    // If a teammate is attacking or up the road and we shouldn't bridge yet, stay back and sit in / control calmly
    if ((teammateAttackingAnywhere || teammateInFrontGroup) && !allowTeamBridge) {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // In multi-team peloton (>= 8 riders), only designated controlling pacers pull smoothly;
    // all other domestiques stay sheltered inside the pack without chasing random surges.
    if (isLargePack) {
      if (isDesignatedPacer && wPrimeRatio >= 0.20 && !rider.isBonked) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // Small groups / non-peloton fallback: chase down opponent attacks unless a teammate is already chasing
    if (opponentAttackingInGroup && wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
      if (!teammateChasing) {
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
        };
      } else {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
    }

    // In lead group (or same group) with leader: rotate & pull until out of W'
    if (wPrimeRatio < 0.15 || rider.isBonked) {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '💧',
      };
    }

    const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
    // If team leader is stuck with this domestique in a trailing group and reserves > 65%, pull harder to bridge
    let domPullWatts = pullEval.calculatedWatts;
    if (myGroupIdx > 0 && wPrimeRatio > 0.65 && (rider.pacelinePhase === 'pulling' || !myGroup.pacelineState)) {
      const gapAhead = groups[myGroupIdx - 1].leadDistance - rider.distance;
      if (gapAhead > 25) {
        const rawBridgeWatts = Math.max(domPullWatts, Math.round(rider.criticalPower * (1.10 + Math.min(0.12, (wPrimeRatio - 0.65) * 0.35))));
        domPullWatts = calculateRegulatedPullWattage({
          rider,
          basePullWatts: rawBridgeWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: 0.56,
        }).targetWatts;
      }
    }
    return {
      targetPower: domPullWatts,
      posture: 'drops',
      role: 'pull',
      triggerEmoji: '🚴',
    };
  }

  // 3. Solo Rider (broken away alone or dropped off the back)
  if (isSolo) {
    if (rider.isRecoveringWPrime) {
      return {
        targetPower: Math.round(rider.criticalPower * 0.75),
        posture: 'hoods',
        role: 'recover',
        triggerEmoji: '💧',
      };
    }
    const soloGroupAhead = myGroupIdxGlobal > 0 ? groups[myGroupIdxGlobal - 1] : undefined;
    const soloGapToImmediatelyAhead = soloGroupAhead ? soloGroupAhead.leadDistance - rider.distance : 0;
    const soloGapToFront = groups[0] ? groups[0].leadDistance - rider.distance : 0;
    const soloGapAhead = soloGroupAhead ? Math.max(soloGapToImmediatelyAhead, soloGapToFront) : 0;

    // Enforce second-half rules for solo domestiques too:
    const soloSecondHalfLeader = protectedLeader ?? myTeamLeaderSafe;
    const soloSecondHalfLeaderGrpIdx = soloSecondHalfLeader
      ? groups.findIndex((g) => g.riderIds.includes(soloSecondHalfLeader.id))
      : -1;
    const isDomestiqueSecondHalf = rider.raceMode === 'team' && rider.teamRole === 'domestique' && raceProgress >= 0.50;
    const secondHalfBlocksSoloBridge = Boolean(
      isDomestiqueSecondHalf &&
        soloSecondHalfLeader &&
        !soloSecondHalfLeader.hasFinished &&
        soloSecondHalfLeaderGrpIdx !== -1 &&
        myGroupIdxGlobal > soloSecondHalfLeaderGrpIdx &&
        (soloSecondHalfLeaderGrpIdx === 0 ||
          (soloSecondHalfLeader.wasInGroup1 && (soloSecondHalfLeader.outsideGroup1Seconds ?? 0) < 60.0))
    );
    const secondHalfAllowsSoloRescue = Boolean(
      isDomestiqueSecondHalf &&
        soloSecondHalfLeader &&
        !soloSecondHalfLeader.hasFinished &&
        soloSecondHalfLeaderGrpIdx >= 1 &&
        myGroupIdxGlobal > soloSecondHalfLeaderGrpIdx &&
        (!soloSecondHalfLeader.wasInGroup1 || (soloSecondHalfLeader.outsideGroup1Seconds ?? 0) >= 60.0)
    );

    const isSoloProtectorBehind =
      !secondHalfBlocksSoloBridge &&
      Boolean(protectedLeader && !protectedLeader.hasFinished && protectedLeader.distance - rider.distance > 12);
    const soloBridgeMinW =
      secondHalfAllowsSoloRescue
        ? 0.35
        : isSoloProtectorBehind || hasRemainingSprintJob || rider.stageJob === 'protect-gc' || rider.stageJob === 'protect-sprint' || rider.stageJob === 'protect-kom'
          ? 0.45
          : hasRemainingKomJob
            ? 0.48
            : hasStageJobPackBridgeNeed
              ? 0.55
              : 0.65;
    const teamAllowsSoloBridge =
      !secondHalfBlocksSoloBridge &&
      (rider.raceMode !== 'team' ||
        secondHalfAllowsSoloRescue ||
        isSoloProtectorBehind ||
        hasStageJobPackBridgeNeed ||
        (!teammateInFrontGroup && !teammateAttackingAnywhere) ||
        (allowTeamBridge && !(raceProgress >= 0.50 && myTeamLeaderSafe && leaderGroupIdxGlobal === 0 && myGroupIdxGlobal > 0)));
    const minSoloGapTrigger =
      soloGroupAhead && soloGroupAhead.riderIds.length >= 6 && !groupAheadIsTeammateBreak ? 8.5 : 12;
    if (
      soloGroupAhead &&
      soloGapAhead > minSoloGapTrigger &&
      wPrimeRatio >= soloBridgeMinW &&
      teamAllowsSoloBridge &&
      (!rider.chaseCooldown || rider.chaseCooldown <= 0)
    ) {
      rider.chaseCommitTimer = 10.0;
      const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
      return {
        targetPower: chaseEval.calculatedWatts,
        posture: 'drops',
        role: 'chase',
        triggerEmoji: '🎯',
      };
    }

    // If a team domestique accidentally rode just off the front of their leader's group (<= 40m)
    // without an active breakaway move, ease smoothly back onto the front of the leader's group.
    if (
      rider.raceMode === 'team' &&
      rider.teamRole === 'domestique' &&
      !rider.isBonked &&
      rider.stageJob !== 'breakaway' &&
      playerTeamOrder !== 'break' &&
      (!rider.attackCooldown || rider.attackCooldown <= 0) &&
      myTeamLeaderSafe &&
      !myTeamLeaderSafe.hasFinished &&
      leaderGroupIdxGlobal > myGroupIdxGlobal &&
      rider.distance - myTeamLeaderSafe.distance <= 40.0
    ) {
      const anchorSpeed = Math.max(
        4.0,
        (groups[leaderGroupIdxGlobal]?.avgSpeed ?? myTeamLeaderSafe.speed) - 0.35
      );
      const waitEval = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed || anchorSpeed,
        leaderSpeedMps: anchorSpeed,
        gapMeters: BIKE_LENGTH + 0.65,
        targetGapMeters: BIKE_LENGTH + 0.65,
        isPackDraftMode: false,
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.31,
        draftReduction: rider.draftBenefit || 0,
        posture: 'hoods',
        criticalPower: rider.criticalPower || 300,
        wPrimeBal: rider.wPrimeBal ?? 15000,
        isBonked: !!rider.isBonked,
      });
      const waitWatts =
        (rider.currentGradient || 0) < -0.015
          ? waitEval.targetWatts
          : Math.min(Math.round(rider.criticalPower * 0.72), Math.max(Math.round(rider.criticalPower * 0.48), waitEval.targetWatts));
      return {
        targetPower: waitWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    let soloTargetWatts = Math.round(rider.criticalPower * 0.82);
    if (rider.archetype === 'rouleur') {
      soloTargetWatts = Math.round(rider.criticalPower * 0.90);
    } else if (rider.archetype === 'puncheur') {
      soloTargetWatts = Math.round(rider.criticalPower * 0.86);
    } else if (rider.archetype === 'climber') {
      soloTargetWatts = Math.round(rider.criticalPower * 0.80);
    } else if (rider.archetype === 'sprinter') {
      soloTargetWatts = Math.round(rider.criticalPower * 0.78);
    }
    return {
      targetPower: soloTargetWatts,
      posture: rider.speed > 12.5 ? 'drops' : 'hoods',
      role: 'pull',
    };
  }

  // 4. In a Group: Tactical Paceline, Cooperation, and Harmony Dynamics
  const minWPrimeForRetry = (rider.failedAttackCount && rider.failedAttackCount > 0) ? 0.80 : 0.60;
  const teamBlocksNewAttack =
    rider.raceMode === 'team' &&
    (teammateAttackingAnywhere || teammateChasingAnywhere || teammateInFrontGroup) &&
    raceProgress < 0.80;
  const canAttack =
    (!rider.attackCooldown || rider.attackCooldown <= 0) &&
    !rider.isBonked &&
    !isQuietOpening &&
    !teamBlocksNewAttack &&
    wPrimeRatio >= minWPrimeForRetry;

  // Check if someone in the rider's group is already actively attacking
  const someoneAttacking = myGroup ? myGroup.riderIds.some((id) => {
    const other = allRiders.find((r) => r.id === id);
    return other && other.id !== rider.id && other.targetRole === 'attack';
  }) : false;

  // Check if an approaching rider is within 15m behind who can help share the chase
  const approachingRiderBehind = allRiders.find((r) => {
    if (r.id === rider.id) return false;
    const gap = rider.distance - r.distance;
    return gap > 0 && gap <= 15.0; // Within 15m draft/bridge zone
  });

  // Early-race conservation: In the first 3.5 km (or while protecting a teammate ahead), skip reactive chasing
  const isEarlyRace = distanceKm < 3.5;
  const teamAllowsGroupBridge =
    rider.raceMode !== 'team' ||
    (!teammateAttackingAnywhere && !teammateChasingAnywhere && !teammateInFrontGroup) ||
    allowTeamBridge;

  const myGroupRidersForSection4 = myGroup
    ? myGroup.riderIds
        .map((id) => allRiders.find((r) => r.id === id))
        .filter((r): r is RiderState => !!r)
    : [];
  const isLargeTeamPelotonSection4 = isTeamPelotonGroup(myGroupRidersForSection4);

  // Check if a dangerous opponent is actively attacking or gapping the group ahead (within 50m)
  const hasSelectiveMarkingJob =
    rider.stageJob === 'protect-gc' ||
    rider.stageJob === 'protect-kom' ||
    rider.stageJob === 'protect-sprint' ||
    rider.stageJob === 'mark-gc' ||
    rider.stageJob === 'mark-kom';

  // In multi-team pelotons, early/mid-stage moves are only covered by Leaders with selective
  // marking duties or Marking Specialists (not by sprinters or unthreatened leaders waiting for the finale).
  const riderRespondsInTeamPeloton =
    !isLargeTeamPelotonSection4 ||
    hasSelectiveMarkingJob ||
    (isLeaderTeamRole(rider.teamRole) &&
      (raceProgress >= 0.72 ||
        distToGoMeters <= 7500 ||
        (rider.stageJob === 'gain-gc' && Boolean(stageProfile.biggestClimbSectorId && sector.id === stageProfile.biggestClimbSectorId))));

  const dangerousAttackerAhead =
    !isEarlyRace && teamAllowsGroupBridge && riderRespondsInTeamPeloton
      ? allRiders.find((r) => {
          if (r.id === rider.id || (r.team && r.team === rider.team)) return false;
          if (r.distance < rider.distance || r.distance - rider.distance > 50.0) return false;
          if (r.targetRole !== 'attack' && r.power <= r.criticalPower * 1.35) return false;
          if (isLowThreatEarlyGcDomestique(r, raceProgress)) {
            return rider.stageJob === 'breakaway' && r.distance - rider.distance <= 35.0;
          }
          if (hasSelectiveMarkingJob) {
            return (
              isMarkedRivalForJob(rider, r) ||
              (rider.stageJob === 'protect-gc' && distToGoMeters <= 5000 && isDangerousAttacker(r, raceProgress))
            );
          }
          return isDangerousAttacker(r, raceProgress);
        })
      : undefined;

  if (dangerousAttackerAhead && wPrimeRatio >= 0.40 && !rider.isBonked && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
    const gap = dangerousAttackerAhead.distance - rider.distance;
    const isRivalOrContender =
      isMarkedRivalForJob(rider, dangerousAttackerAhead) ||
      rider.isRival ||
      (rider.rating ?? 0) >= (dangerousAttackerAhead.rating ?? 38.0) - 3.0;

    // Rivals with >= 60% W' start a 1-3s reaction delay to jump and follow wheel
    if (isRivalOrContender && wPrimeRatio >= 0.60 && canAttack && gap <= 25.0) {
      if (rider.attackReactionDelay === undefined) {
        rider.attackReactionDelay = 1.0 + Math.random() * 2.0;
        rider.statusEmoji = '⚡';
        rider.statusEmojiTimer = 2.0;
      }
    }

    // Rouleurs, marking jobs, and fit contenders launch a committed 10s chase
    const isNaturalChaser =
      hasSelectiveMarkingJob ||
      (!isLargeTeamPelotonSection4 &&
        (rider.teamRole === 'domestique' ||
          hasPhenotype(rider, 'rouleur') ||
          hasPhenotype(rider, 'time trialist') ||
          rider.archetype === 'rouleur' ||
          rider.archetype === 'all-rounder'));

    if (isNaturalChaser || isRivalOrContender) {
      rider.chaseCommitTimer = 10.0;
      const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
      return {
        targetPower: chaseEval.calculatedWatts,
        posture: 'drops',
        role: 'chase',
        triggerEmoji: '🎯',
      };
    }
  }

  const myGroupIdx = myGroup ? groups.findIndex((g) => g.id === myGroup.id) : 0;

  // Second-half lead-group leader cooperation:
  // When leaders are out in front in Group 1 together (<= 10 riders) in the second half of a stage
  // with W' >= 20% and without their own domestique already pulling in the group, they rotate & pull together;
  // once W' dips < 20% or chasers swell the group > 10 riders, they sit back in.
  const teammateAttackingInMyGroup = myGroupRidersForSection4.some(
    (m) => m.id !== rider.id && m.team && rider.team && m.team === rider.team && m.targetRole === 'attack'
  );
  const leadersInMyGroupCount = myGroupRidersForSection4.filter(
    (m) => isLeaderTeamRole(m.teamRole) && !m.hasFinished && !m.isBonked
  ).length;
  const hasOwnPullingDomInGroup =
    getActiveTeamPullingDomsInGroup(rider, myGroupRidersForSection4).length > 0;
  const shouldLeadGroupLeaderWorkTogether = Boolean(
    !rider.isPlayer &&
      !rider.isBonked &&
      !rider.isRecoveringWPrime &&
      wPrimeRatio >= 0.20 &&
      raceProgress >= 0.50 &&
      isLeaderTeamRole(rider.teamRole) &&
      myGroupIdx === 0 &&
      myGroup &&
      myGroup.riderIds.length >= 2 &&
      myGroup.riderIds.length <= 10 &&
      leadersInMyGroupCount >= 2 &&
      !hasOwnPullingDomInGroup &&
      !teammateAttackingInMyGroup
  );
  const buildLeadGroupCoopOrDraftDecision = () => {
    if (shouldLeadGroupLeaderWorkTogether) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: (rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods') as AeroPosture,
        role: 'pull' as TacticalRole,
        triggerEmoji: '🤝',
      };
    }
    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    return {
      targetPower: draftEval.calculatedWatts,
      posture: 'hoods' as AeroPosture,
      role: 'draft' as TacticalRole,
    };
  };

  // 4a. Leader Stage-Job Execution (runs prior to generic harmony/archetype fallbacks so assigned jobs govern tactics)
  const isMountainClimbPre =
    sector.category === 'cat1' ||
    sector.category === 'cat2' ||
    sector.category === 'hc' ||
    sector.avgGradient > 0.055 ||
    rider.currentGradient > 0.06;
  const isRollingKickerPre =
    sector.terrainStyle === 'undulated' ||
    sector.category === 'cat3' ||
    sector.category === 'cat4' ||
    (sector.avgGradient >= 0.035 && sector.avgGradient <= 0.065);
  const isFlatPre = Math.abs(sector.avgGradient) <= 0.015 && !isMountainClimbPre && !isRollingKickerPre;

  if (rider.stageJob && !rider.isBonked && !rider.isRecoveringWPrime) {
    // LEADER JOB: Protect GC Position / Protect Sprint Lead / Protect KOM Lead
    if (
      rider.stageJob === 'protect-gc' ||
      rider.stageJob === 'protect-sprint' ||
      rider.stageJob === 'protect-kom'
    ) {
      // Check marked direct standing rivals up the road or surging inside group
      const markedThreatAhead = allRiders.find((other) => {
        if (!isMarkedRivalForJob(rider, other)) return false;
        const gIdx = groups.findIndex((g) => g.riderIds.includes(other.id));
        const gap = other.distance - rider.distance;
        const isInEarlierGroup = gIdx !== -1 && gIdx < myGroupIdx && gap > 0 && gap <= 240;
        const isSurgingNearby =
          gIdx === myGroupIdx &&
          gap >= 0 &&
          gap <= 55 &&
          (other.targetRole === 'attack' || other.power > other.criticalPower * 1.32);
        return isInEarlierGroup || isSurgingNearby;
      });

      if (markedThreatAhead) {
        const threatGap = markedThreatAhead.distance - rider.distance;
        const isAttackMove = markedThreatAhead.targetRole === 'attack' || markedThreatAhead.power > markedThreatAhead.criticalPower * 1.32;
        if (isAttackMove && threatGap <= 30 && wPrimeRatio >= 0.60 && canAttack) {
          rider.attackCooldown = 35.0;
          return {
            targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.46)),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🛡️',
            speech: `Covering ${markedThreatAhead.name.split(' ').slice(-1)[0]}!`,
          };
        }
        if (wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🎯',
            speech: `Marking ${markedThreatAhead.name.split(' ').slice(-1)[0]}!`,
          };
        }
      }

      // If defending Sprint or KOM jersey, still contest matching banners
      if (rider.stageJob === 'protect-sprint') {
        const nextSprint = routeBanners
          .filter((b) => b.type === 'sprint' && b.distanceKm * 1000 > rider.distance)
          .sort((a, b) => a.distanceKm - b.distanceKm)[0];
        if (nextSprint) {
          const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
          if (distToSprint <= 320 && wPrimeRatio >= 0.38 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            rider.attackCooldown = 35.0;
            return {
              targetPower: calculateSprintPower(rider),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🟢',
              speech: 'Defending green jersey points!',
            };
          }
          if (distToSprint <= 680 && wPrimeRatio >= 0.30) {
            return {
              targetPower: Math.round(rider.criticalPower * 1.12),
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🟢',
            };
          }
        }
      } else if (rider.stageJob === 'protect-kom') {
        const nextKom = routeBanners
          .filter((b) => b.type === 'kom' && b.distanceKm * 1000 > rider.distance)
          .sort((a, b) => a.distanceKm - b.distanceKm)[0];
        if (nextKom) {
          const distToKom = nextKom.distanceKm * 1000 - rider.distance;
          if (distToKom <= 360 && wPrimeRatio >= 0.40 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            rider.attackCooldown = 35.0;
            return {
              targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🔴',
              speech: 'Defending KOM points!',
            };
          }
          if (distToKom <= 950 && wPrimeRatio >= 0.30) {
            return {
              targetPower: Math.round(rider.criticalPower * 1.14),
              posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
              role: 'pull',
              triggerEmoji: '🔴',
            };
          }
        }
      }

      // If dropped behind a larger peloton (or stuck in a small dropped split) while defending jersey, chase back when fit
      const isDroppedFromPackProtect =
        myGroupIdx > 0 &&
        (Boolean(myGroup && myGroup.riderIds.length <= 5) ||
          groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 6));
      if (rider.stageJob === 'protect-gc' && isDroppedFromPackProtect && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🟡',
          };
        }
      }

      // Otherwise work together if in a second-half <=10-rider lead group with fellow leaders, or stay safe in wheels
      return buildLeadGroupCoopOrDraftDecision();
    }

    // LEADER JOB: Gain GC Time (attack decisively on the biggest climb of the day)
    if (rider.stageJob === 'gain-gc') {
      const onBiggestClimb = Boolean(
        stageProfile.biggestClimbSectorId && sector.id === stageProfile.biggestClimbSectorId
      );

      if (onBiggestClimb) {
        const climbLenM = Math.max(200, (sector.endKm - sector.startKm) * 1000);
        const distInClimb = rider.distance - sector.startKm * 1000;
        const canLaunchClimbAttack =
          distInClimb >= climbLenM * 0.20 &&
          wPrimeRatio >= 0.62 &&
          !someoneAttacking &&
          !teamBlocksNewAttack &&
          (!rider.attackCooldown || rider.attackCooldown <= 0);

        if (canLaunchClimbAttack) {
          rider.attackCooldown = 50.0;
          return {
            targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'attack',
            triggerEmoji: '🟡',
            speech: `Attacking ${stageProfile.biggestClimbName || 'biggest climb'} for GC!`,
          };
        }

        // Ride high climb tempo between surges
        return {
          targetPower: Math.round(rider.criticalPower * 1.04),
          posture: rider.currentGradient > 0.06 ? 'standing' : 'hoods',
          role: 'pull',
          triggerEmoji: '🟡',
        };
      }

      // Fallback on flat/undulated stages without a designated climb sector: attack late kicker or final 6km
      if (!stageProfile.biggestClimbSectorId && (distToGoMeters <= 6000 || (!isPreMidpoint && isRollingKickerPre))) {
        if (wPrimeRatio >= 0.68 && canAttack && !someoneAttacking && Math.random() < Math.min(0.25, 0.022 * dtSeconds)) {
          rider.attackCooldown = 50.0;
          return {
            targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
            posture: 'drops',
            role: 'attack',
            triggerEmoji: '🟡',
            speech: 'Launching GC move!',
          };
        }
      }

      // If dropped behind a larger pack (or in a small dropped tail split) before climb, bridge up if reserves allow
      const isDroppedFromPackGain =
        myGroupIdx > 0 &&
        (Boolean(myGroup && myGroup.riderIds.length <= 5) ||
          groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 6));
      if (isDroppedFromPackGain && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🟡',
          };
        }
      }

      // Conserve W' before the biggest climb (unless collaborating in a <=10-rider lead group after midpoint)
      return buildLeadGroupCoopOrDraftDecision();
    }

    // LEADER JOB: Earn Sprint Points (stay in Group 1 until final sprint banner, contest every sprint)
    if (rider.stageJob === 'earn-sprint-points') {
      const hasRemainingSprint = stageProfile.lastSprintKm !== null && distanceKm <= stageProfile.lastSprintKm + 0.15;
      const nextSprint = routeBanners
        .filter((b) => b.type === 'sprint' && b.distanceKm * 1000 > rider.distance)
        .sort((a, b) => a.distanceKm - b.distanceKm)[0];

      if (nextSprint) {
        const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
        if (distToSprint <= 340 && wPrimeRatio >= 0.35 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          rider.attackCooldown = 30.0;
          return {
            targetPower: calculateSprintPower(rider),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🟢',
            speech: 'Sprinting for banner points!',
          };
        }
        if (distToSprint <= 720 && wPrimeRatio >= 0.28) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.14),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🟢',
          };
        }
      }

      // Fight to stay in Group 1 while sprints remain (or final run-in)
      if ((hasRemainingSprint || distToGoMeters <= 8000) && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.45) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🟢',
          };
        }
      }

      return buildLeadGroupCoopOrDraftDecision();
    }

    // LEADER JOB: Earn KOM Points (stay in Group 1 until final KOM crest, kick over every KOM banner)
    if (rider.stageJob === 'earn-kom-points') {
      const hasRemainingKom = stageProfile.lastKomKm !== null && distanceKm <= stageProfile.lastKomKm + 0.15;
      const nextKom = routeBanners
        .filter((b) => b.type === 'kom' && b.distanceKm * 1000 > rider.distance)
        .sort((a, b) => a.distanceKm - b.distanceKm)[0];

      if (nextKom) {
        const distToKom = nextKom.distanceKm * 1000 - rider.distance;
        if (distToKom <= 380 && wPrimeRatio >= 0.38 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          rider.attackCooldown = 35.0;
          return {
            targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🔴',
            speech: 'Attacking for KOM points!',
          };
        }
        if (distToKom <= 950 && wPrimeRatio >= 0.30) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.15),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'pull',
            triggerEmoji: '🔴',
          };
        }
      }

      // Bridge back to Group 1 if KOM banners remain
      if (hasRemainingKom && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.48) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 18 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🔴',
          };
        }
      }

      if (isFlatPre || !hasRemainingKom || !isMountainClimbPre) {
        return buildLeadGroupCoopOrDraftDecision();
      }
    }

    // LEADER JOB: Win Stage (conserve early, cover/launch late decisive winning move or bunch sprint)
    if (rider.stageJob === 'win-stage') {
      const isLateWinWindow = raceProgress >= 0.72 || distToGoMeters <= 7500;
      const largePackAhead =
        myGroupIdx > 0 &&
        groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 8);
      if ((isLateWinWindow || largePackAhead) && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🎯',
          };
        }
      }

      if (!isSprinterPhenotype && isLateWinWindow && canAttack && !someoneAttacking && wPrimeRatio >= 0.68) {
        const terrainOk = isMountainClimbPre || isRollingKickerPre || distToGoMeters <= 4000;
        if (terrainOk && Math.random() < Math.min(0.25, 0.025 * dtSeconds)) {
          rider.attackCooldown = 50.0;
          return {
            targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'attack',
            triggerEmoji: '👑',
            speech: 'Attacking for the stage win!',
          };
        }
      }

      // Leaders targeting stage win work together in small <=10-rider lead groups past 50% (W' >= 20%),
      // or stay sheltered inside larger packs
      return buildLeadGroupCoopOrDraftDecision();
    }
  }

  // Trailing Group Pursuit: If behind the front group (> 25m gap), riders with fresh reserves (> 65% W')
  // and natural chase engines rotate harder and bridge instead of losing time sitting on full W'
  const isFreshContenderForBridge = wPrimeRatio > 0.65 && rider.archetype !== 'wheelsucker';
  const isRouleurOrAllRounder = rider.archetype === 'rouleur' || rider.archetype === 'all-rounder';

  if (
    !rider.isRecoveringWPrime &&
    !rider.isBonked &&
    myGroupIdx > 0 &&
    teamAllowsGroupBridge &&
    (isFreshContenderForBridge || isRouleurOrAllRounder)
  ) {
    const targetGroupAhead = groups[myGroupIdx - 1] || groups[0];
    const gapToAhead = targetGroupAhead.leadDistance - rider.distance;
    const gapToLeader = groups[0].leadDistance - rider.distance;
    const effectiveGap = Math.max(gapToAhead, gapToLeader);

    if (effectiveGap > 25) {
      const groupHasCooperation = Boolean(approachingRiderBehind || (myGroup && myGroup.riderIds.length > 1));
      const actualPullersCount = myGroup
        ? myGroup.riderIds.filter((id) => {
            const member = allRiders.find((r) => r.id === id);
            return member && (member.targetRole === 'pull' || member.targetRole === 'chase' || member.targetRole === 'attack');
          }).length
        : 0;
      const groupStalled = Boolean(myGroup && myGroup.riderIds.length > 1 && actualPullersCount === 0);

      if (groupHasCooperation && !(groupStalled && wPrimeRatio > 0.65)) {
        // Rotate harder when carrying fresh W' (> 65%) on the front of the chasing paceline
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        const wPrimeBoostFactor = wPrimeRatio > 0.65
          ? 1.08 + Math.min(0.14, (wPrimeRatio - 0.65) * 0.40)
          : 1.02;
        const isOnFrontPull = rider.pacelinePhase === 'pulling' || !myGroup?.pacelineState;
        const rawChaseWatts = isOnFrontPull
          ? Math.round(Math.max(pullEval.calculatedWatts, rider.criticalPower * wPrimeBoostFactor))
          : pullEval.calculatedWatts;
        const chaseWatts =
          isOnFrontPull && myGroup && myGroupRidersForSection4.length >= 2
            ? calculateRegulatedPullWattage({
                rider,
                basePullWatts: rawChaseWatts,
                myGroup,
                myGroupRiders: myGroupRidersForSection4,
                allRiders,
                minPullFloorRatio: 0.56,
              }).targetWatts
            : rawChaseWatts;

        return {
          targetPower: chaseWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: approachingRiderBehind ? '🤝' : (wPrimeRatio > 0.65 ? '💨' : '🤝'),
          speech:
            approachingRiderBehind && Math.random() < 0.08
              ? "Good, you're here! Let's rotate together to catch them!"
              : undefined,
        };
      } else if (wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        // Isolated rider or stalled trailing pack with high W': commit to a full TT bridge
        rider.chaseCommitTimer = 10.0;
        const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
        return {
          targetPower: chaseEval.calculatedWatts,
          posture: 'drops',
          role: 'chase',
          triggerEmoji: '🎯',
        };
      }
    }
  }

  // Team Race cohesion hold: if a teammate is actively attacking or ahead in a breakaway (before final 20% and leader not behind),
  // stay back in the pack sitting in so we don't sabotage our own teammate's move
  if (rider.raceMode === 'team' && (teammateAttackingAnywhere || teammateInFrontGroup) && !allowTeamBridge) {
    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    return {
      targetPower: draftEval.calculatedWatts,
      posture: 'hoods',
      role: 'draft',
    };
  }

  // GROUP HARMONY / COOPERATION REACTIONS:
  // Evaluates both group-wide harmony and rider harmony strain
  const groupHarmony = myGroup?.harmony ?? 100;
  const riderHarmony = rider.harmony ?? groupHarmony;
  const effectiveHarmony = Math.min(groupHarmony, riderHarmony);

  if (effectiveHarmony < 50) {
    // Strained cooperation (<50 harmony): AI pullers grow disgruntled
    triggerEmoji = '😠';

    if (effectiveHarmony < 25) {
      // Critical disgruntlement (<25 harmony): Contender harmony attacks are held back until past 50% of stage
      const isRouleur = hasPhenotype(rider, 'rouleur');
      const wantsInitialAttack = (!isRouleur && rider.bib % 2 === 1 && wPrimeRatio >= 0.60) ||
        (effectiveHarmony < 15 && !someoneAttacking && rider.archetype !== 'wheelsucker' && wPrimeRatio >= 0.60);
      const wantsCounterAttack = effectiveHarmony < 15 && someoneAttacking && rider.bib % 2 === 1 && (rider.archetype === 'puncheur' || rider.archetype === 'climber') && wPrimeRatio >= 0.60;

      if (!isPreMidpoint && (wantsInitialAttack || wantsCounterAttack) && canAttack) {
        targetPower = Math.round(rider.criticalPower * 1.45);
        posture = 'drops';
        role = 'attack';
        triggerEmoji = '😠';
        speech = wantsCounterAttack
          ? "Group has fallen apart! Counter-attack!"
          : "I'm not dragging everyone to the line!";
        return { targetPower, posture, role, triggerEmoji, speech };
      } else {
        if (isRouleur && !rider.isBonked && !rider.isRecoveringWPrime) {
          // Rouleurs have a higher tendency to rotate and pull even when unhappy
          const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: pullEval.calculatedWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '😤',
            speech: "Nobody else is pulling, but I will keep working!",
          };
        }
        // Strike / refuse to pull: sit in and stop working
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        targetPower = draftEval.calculatedWatts;
        posture = 'hoods';
        role = 'draft';
        triggerEmoji = '😤';
        speech = "Nobody else is pulling! I'm sitting in!";
        return { targetPower, posture, role, triggerEmoji, speech };
      }
    } else {
      // Strained cooperation (25 <= effectiveHarmony < 50):
      // Hold attacks until past 50% of stage; vocal complaints only early
      const tensionRisk = ((50 - effectiveHarmony) / 25) * 0.015;
      if (!isPreMidpoint && Math.random() < tensionRisk && wPrimeRatio >= 0.65 && canAttack) {
        targetPower = Math.round(rider.criticalPower * 1.35);
        posture = 'drops';
        role = 'attack';
        triggerEmoji = '😠';
        speech = "Work together or I'm gone!";
        return { targetPower, posture, role, triggerEmoji, speech };
      } else if (Math.random() < 0.012) {
        speech = "Need more riders taking pulls!";
      }
    }
  }

  // Wheelsuckers or W' recovery hysteresis (< 20% -> 30%) conserve energy and sit in
  if (rider.archetype === 'wheelsucker' || rider.isRecoveringWPrime) {
    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    return {
      targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
      posture: 'hoods',
      role: 'draft',
      triggerEmoji: rider.isRecoveringWPrime ? '💧' : triggerEmoji,
      speech,
    };
  }

  // 5. Course Profile Tactical Strategy based on Rider Archetype & Terrain:
  // Group cooperation is the default. Working in a group is much smarter on energy.
  // Attacks in preferred zones happen only when fresh (W' >= 65-70%) and group pace is sluggish (harmony < 75).

  const isMountainClimb =
    sector.category === 'cat1' ||
    sector.category === 'cat2' ||
    sector.category === 'hc' ||
    sector.avgGradient > 0.055 ||
    rider.currentGradient > 0.06;

  const isRollingKicker =
    sector.terrainStyle === 'undulated' ||
    sector.category === 'cat3' ||
    sector.category === 'cat4' ||
    (sector.avgGradient >= 0.035 && sector.avgGradient <= 0.065);

  const isPavéCobbles = sector.roadType === 'cobbles';
  const isFlatSector = Math.abs(sector.avgGradient) <= 0.015 && !isMountainClimb && !isRollingKicker;

  const isGC = hasPhenotype(rider, 'gc');
  const isClimber = hasPhenotype(rider, 'climber') || rider.archetype === 'climber';
  const isPuncheur = hasPhenotype(rider, 'puncheur') || rider.archetype === 'puncheur';
  const isBreakaway = hasPhenotype(rider, 'breakaway');
  const isTT = hasPhenotype(rider, 'time trialist');
  const isClassics = hasPhenotype(rider, 'classics');
  const isRouleur = hasPhenotype(rider, 'rouleur') || rider.archetype === 'rouleur';
  const isSprinter = hasPhenotype(rider, 'sprinter') || rider.archetype === 'sprinter';
  const isGravelOrCobbles = isPavéCobbles || sector.roadType === 'sterrato' || sector.id.includes('cobble') || sector.id.includes('sterrato');

  // Target-Driven AI Classification Priorities (KOM / Sprint / GC) — legacy fallback when no explicit stageJob is set
  if (rider.teamTarget && !rider.isBonked && !rider.isRecoveringWPrime) {
    if (rider.teamTarget === 'kom') {
      const nextKom = routeBanners
        .filter((b) => b.type === 'kom' && b.distanceKm * 1000 > rider.distance)
        .sort((a, b) => a.distanceKm - b.distanceKm)[0];
      if (nextKom) {
        const distToKom = nextKom.distanceKm * 1000 - rider.distance;
        if (distToKom <= 350 && wPrimeRatio >= 0.45 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          rider.attackCooldown = 40.0;
          return {
            targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🔴',
            speech: 'Sprinting for KOM points!',
          };
        }
        if (distToKom <= 950 && wPrimeRatio >= 0.32) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.14),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'pull',
            triggerEmoji: '🔴',
          };
        }
      }
      // Outside active climb/KOM approach, save energy on flats unless chasing ahead or sharing front group pulls
      if (isFlatSector && myGroupIdx === 0) {
        return buildLeadGroupCoopOrDraftDecision();
      }
    } else if (rider.teamTarget === 'sprint') {
      const nextSprint = routeBanners
        .filter((b) => b.type === 'sprint' && b.distanceKm * 1000 > rider.distance)
        .sort((a, b) => a.distanceKm - b.distanceKm)[0];
      if (nextSprint) {
        const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
        if (distToSprint <= 300 && wPrimeRatio >= 0.40 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          rider.attackCooldown = 40.0;
          return {
            targetPower: calculateSprintPower(rider),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🟢',
            speech: 'Contesting sprint points!',
          };
        }
        if (distToSprint <= 650 && wPrimeRatio >= 0.30) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.12),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🟢',
          };
        }
      }
      // Sprint-targeted leaders conserve in wheels outside final 1.2km and sprint banners (unless rotating in <=10 lead group)
      if (distToGoMeters > 1200 && myGroupIdx === 0) {
        return buildLeadGroupCoopOrDraftDecision();
      }
    } else if (rider.teamTarget === 'gc') {
      // GC-targeted riders behind the front group actively bridge when carrying solid W'
      if (myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.55) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 20 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const chaseEval = calculateTacticalWattage(rider, 'chase', allRiders, groups);
          return {
            targetPower: chaseEval.calculatedWatts,
            posture: 'drops',
            role: 'chase',
            triggerEmoji: '🟡',
          };
        }
      }
    }
  }

  // Team Race AI Leader / Co-Leader Selection Point: launch decisive attack only after 50% stage midpoint
  if (
    rider.raceMode === 'team' &&
    (rider.teamRole === 'leader' ||
      rider.teamRole === 'secondary-leader' ||
      rider.teamRole === 'third-leader') &&
    (!rider.teamTarget || rider.teamTarget === 'gc' || (rider.teamTarget === 'kom' && isMountainClimb)) &&
    !rider.isPlayer &&
    !isPreMidpoint &&
    canAttack &&
    !someoneAttacking &&
    wPrimeRatio >= 0.65
  ) {
    const isSelectionPoint =
      ((isClimber || isGC || rider.teamTarget === 'gc' || rider.teamTarget === 'kom') && isMountainClimb) ||
      (isPuncheur && isRollingKicker) ||
      (isClassics && isGravelOrCobbles) ||
      (distanceKm >= totalDistanceKm - 8.0 && (isRollingKicker || isMountainClimb));

    if (isSelectionPoint && Math.random() < Math.min(0.25, 0.025 * dtSeconds)) {
      rider.attackCooldown = 60.0;
      return {
        targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.42)),
        posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
        role: 'attack',
        triggerEmoji: '👑',
        speech: 'Leader making a selection!',
      };
    }
  }

  // 1. GC RIDERS: Conserves energy, attacks near the end of long climbs past 50% distance
  if (isGC) {
    if (isMountainClimb) {
      const sectorDistMeters = (sector.endKm - sector.startKm) * 1000;
      const distIntoSector = rider.distance - sector.startKm * 1000;
      const isNearCrest = distIntoSector >= sectorDistMeters * 0.70 || distIntoSector >= sectorDistMeters - 1500;
      posture = rider.currentGradient > 0.06 ? 'standing' : 'hoods';

      if (!isPreMidpoint && isNearCrest && canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 80 && Math.random() < Math.min(0.25, 0.02 * dtSeconds)) {
        targetPower = Math.round(rider.criticalPower * 1.35);
        role = 'attack';
        triggerEmoji = '👑';
        speech = 'GC attack near the summit!';
        rider.attackCooldown = 45.0;
        return { targetPower, posture, role, triggerEmoji, speech };
      }
      targetPower = Math.round(rider.criticalPower * 1.02);
      role = 'pull';
      return { targetPower, posture, role, triggerEmoji: '👑' };
    } else if (isFlatSector) {
      // Cooperate in <=10-rider second-half lead groups with fellow leaders, otherwise conserve in wheels on flats
      return buildLeadGroupCoopOrDraftDecision();
    }
  }

  // 2. CLIMBERS: Saves energy on flats, rides at or above threshold on climbs, attacks past 50% distance
  if (isClimber) {
    if (isMountainClimb) {
      posture = rider.currentGradient > 0.06 ? 'standing' : 'hoods';
      if (!isPreMidpoint && canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 75 && Math.random() < Math.min(0.25, 0.018 * dtSeconds)) {
        targetPower = Math.round(rider.criticalPower * 1.25);
        role = 'attack';
        triggerEmoji = '⛰️';
        speech = 'Attacking on the mountain climb!';
        rider.attackCooldown = 45.0;
        return { targetPower, posture, role, triggerEmoji, speech };
      }
      targetPower = Math.round(rider.criticalPower * 1.03);
      role = 'pull';
      return { targetPower, posture, role, triggerEmoji: '⛰️' };
    } else if (isFlatSector || isPavéCobbles) {
      return buildLeadGroupCoopOrDraftDecision();
    }
  }

  // 3. PUNCHEURS: Loves to attack on hills or the crest of a climb after 50% distance
  if (isPuncheur && isRollingKicker) {
    posture = rider.currentGradient > 0.05 ? 'standing' : 'drops';
    if (!isPreMidpoint && canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 75 && Math.random() < Math.min(0.25, 0.02 * dtSeconds)) {
      targetPower = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.50));
      role = 'attack';
      triggerEmoji = '⚡';
      speech = 'Punching over the crest!';
      rider.attackCooldown = 40.0;
      return { targetPower, posture, role, triggerEmoji, speech };
    }
  }

  // 4. BREAKAWAY: Rare early breakaway flyers (25%-65% race progress only), likes to pull in small groups
  if (isBreakaway) {
    if (!isQuietOpening && raceProgress <= 0.65 && distanceKm >= 3.5 && canAttack && !someoneAttacking && wPrimeRatio >= 0.80 && Math.random() < Math.min(0.10, 0.005 * dtSeconds)) {
      targetPower = Math.round(rider.criticalPower * 1.30);
      role = 'attack';
      triggerEmoji = '⚡';
      speech = 'Early breakaway attack!';
      rider.attackCooldown = 75.0;
      return { targetPower, posture: 'drops', role, triggerEmoji, speech };
    }
    if (myGroup && myGroup.riderIds.length <= 5 && !rider.isBonked) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '🤝',
      };
    }
  }

  // 5. TIME TRIALIST: Prefers chase, launches solo attack with 5-10km to go (past 50% distance)
  if (isTT) {
    if (!isPreMidpoint && distanceKm >= totalDistanceKm - 10 && distanceKm <= totalDistanceKm - 4 && canAttack && !someoneAttacking && wPrimeRatio >= 0.60 && Math.random() < Math.min(0.25, 0.018 * dtSeconds)) {
      targetPower = Math.round(rider.criticalPower * 1.15);
      role = 'attack';
      triggerEmoji = '⏱️';
      speech = 'Launching long-range time trial attack!';
      rider.attackCooldown = 50.0;
      return { targetPower, posture: 'drops', role, triggerEmoji, speech };
    }
  }

  // 6. CLASSICS: Smart, occasional attacks on gravel or cobbles past 50% distance
  if (isClassics && isGravelOrCobbles) {
    const distIntoSector = rider.distance - sector.startKm * 1000;
    const sectorLengthMeters = Math.max(500, (sector.endKm - sector.startKm) * 1000);
    // Settle into the rough sector first: require at least 1,000m (or 35% of sector)
    const minSectorBuffer = Math.min(1000, sectorLengthMeters * 0.35);

    const attackChance = Math.min(0.25, 0.018 * dtSeconds);

    if (
      !isPreMidpoint &&
      distanceKm >= 3.5 &&
      distIntoSector >= minSectorBuffer &&
      canAttack &&
      !someoneAttacking &&
      wPrimeRatio >= 0.70 &&
      effectiveHarmony < 85 &&
      Math.random() < attackChance
    ) {
      targetPower = Math.round(rider.criticalPower * 1.30);
      posture = 'drops';
      role = 'attack';
      triggerEmoji = '🪨';
      rider.attackCooldown = 45.0; // 45-second cooldown to prevent immediate repeat attacks

      const roughSpeeches = [
        'Attacking on the rough surface!',
        'Punching through the gravel!',
        'Accelerating over the pavé!',
        'Making a move on the stones!',
      ];
      speech = roughSpeeches[(rider.bib + Math.floor(rider.distance / 100)) % roughSpeeches.length];
      return { targetPower, posture, role, triggerEmoji, speech };
    }
  }

  // 7. ROULEURS: Hammer diesel pace, high tendency to pull even when unhappy
  if (isRouleur && !(rider.raceMode === 'team' && isLeaderTeamRole(rider.teamRole))) {
    if (isPavéCobbles || isFlatSector) {
      targetPower = Math.round(rider.criticalPower * 1.02);
      posture = rider.speed > 12.0 ? 'drops' : 'hoods';
      role = 'pull';
      triggerEmoji = isPavéCobbles ? '🔨' : '💨';
      if (isPavéCobbles && Math.random() < 0.02) speech = 'Hammering over the pavé!';
      return { targetPower, posture, role, triggerEmoji, speech };
    } else if (isMountainClimb) {
      targetPower = Math.round(rider.criticalPower * 0.94);
      posture = 'hoods';
      role = 'pull';
      return { targetPower, posture, role };
    }
  }

  // 8. SPRINTERS: Cooperate if in a late <=10-rider lead group with fellow leaders, otherwise conserve in wheels
  if (isSprinter) {
    return buildLeadGroupCoopOrDraftDecision();
  }

  // Rare late breakaway: Sven (bib 7) past 50%
  if (
    !isPreMidpoint &&
    rider.bib === 7 &&
    wPrimeRatio >= 0.85 &&
    canAttack &&
    !someoneAttacking &&
    Math.random() < 0.002
  ) {
    targetPower = Math.round(rider.criticalPower * 1.25);
    role = 'attack';
    triggerEmoji = '⚡';
    speech = 'Breaking away!';
    return { targetPower, posture: 'drops', role, triggerEmoji, speech };
  }

  // Leaders in Team Race mode cooperate in <=10-rider second-half lead groups, otherwise conserve inside the pack
  if (rider.raceMode === 'team' && (isLeaderTeamRole(rider.teamRole) || isLargeTeamPelotonSection4)) {
    return buildLeadGroupCoopOrDraftDecision();
  }

  // Default for cooperating group riders in pack terrain:
  const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
  return {
    targetPower: pullEval.calculatedWatts,
    posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
    role: 'pull',
    triggerEmoji,
    speech,
  };
}

/**
 * Evaluates whether an AI rider should consume an available energy gel based on current glycogen,
 * cooldown, gradient, and tactical race intensity.
 */
export function shouldAiConsumeGel(
  rider: RiderState,
  distToGoMeters: number = Infinity
): boolean {
  if (rider.isPlayer || rider.hasFinished || rider.isBonked) return false;
  if ((rider.gelsRemaining ?? 0) <= 0) return false;
  if ((rider.gelCooldown ?? 0) > 0) return false;

  // Never waste gel inside the final 300m sprint dash unless critically empty
  if (distToGoMeters < 300 && rider.glycogenPercent > 25) return false;

  // Immediate trigger when carbs dip into optimal top-up range (68% + 30% = 98%)
  if (rider.glycogenPercent <= 68) return true;

  // Preemptive feed before/during demanding climbs, attacks, chases, or final 8km push
  const isHighDemand =
    rider.currentGradient > 0.045 ||
    rider.targetRole === 'attack' ||
    rider.targetRole === 'chase' ||
    distToGoMeters <= 8000;

  return isHighDemand && rider.glycogenPercent <= 74;
}

/**
 * Executes an AI energy gel refill if tactically warranted. Returns true if consumed.
 */
export function tryConsumeAiGel(
  rider: RiderState,
  distToGoMeters: number = Infinity
): boolean {
  if (!shouldAiConsumeGel(rider, distToGoMeters)) return false;

  rider.gelsRemaining = Math.max(0, (rider.gelsRemaining ?? 0) - 1);
  rider.gelCooldown = GEL_COOLDOWN_SECONDS;
  rider.glycogenPercent = Math.min(100, rider.glycogenPercent + GEL_GLYCOGEN_RESTORE_PERCENT);

  if (!rider.statusEmoji || rider.statusEmoji === '🚴') {
    rider.statusEmoji = '🍌';
    rider.statusEmojiTimer = 2.0;
  }

  return true;
}


