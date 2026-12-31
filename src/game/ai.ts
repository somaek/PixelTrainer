/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  PelotonGroup,
  AeroPosture,
  TacticalRole,
  TeamOrder,
  CourseBanner,
  KomCategory,
  NeutralPaceCarState,
  SprintTrainCoordinatorState,
} from './types.ts';
import { evaluateSprintTrainAiDirective } from './sprintTrain.ts';
import { evaluateChaseCoalitionAiDirective } from './chaseCoalition.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';
import {
  TeamTacticsContextState,
  evaluateControlThreat,
  getProtectorNoseSlotIndex,
  isProtectorSeatedOnLeaderNose,
  classifyStageThreatProfile,
  selectUserTeamWorkers,
} from './teamTactics.ts';
import { getSectorAtDistance, getActiveRoute } from './track.ts';

const _userTeamWorkerScratch: RiderState[] = [];
const _rivalGatekeeperWorkerScratch: RiderState[] = [];
import {
  calculateTacticalWattage,
  calculateRegulatedPullWattage,
  getActiveTeamPullingDomsInGroup,
  getPacelineRotationState,
  isRiderRotatingOff,
  isTeamPelotonGroup,
  isTopTenRatedInField,
  isLowThreatEarlyBreakawayGroup,
  evaluateBreakawayThreatForGroup,
  getDesignatedControllingPacerIdsForGroup,
  pickClearLaneOffset,
  canSafelyMergeToCenter,
  getRiderByIdMap,
  getPelotonGroupLookup,
  PelotonGroupLookup,
  evaluateLeaderCruisingPosition,
} from './drafting.ts';

export { isTopTenRatedInField };

export const ATTACK_PUNCH_MAX_SPRINT_RATIO = 0.85;
export const ATTACK_PUNCH_GAP_CLEAR_M = 8.0;
export const ATTACK_CLEARANCE_CP_RATIO = 1.28;
export const ATTACK_MIN_PUNCH_CP_RATIO = 1.55;
export const ATTACK_PUNCH_MIN_WPRIME_RATIO = 0.35;

/**
 * Explosive jump power for non-sprint attacks: ~85% of max sprint power
 * (floored at 155% CP for low-sprint riders, capped at maxSprintPower).
 */
export function computeAttackLaunchWatts(
  rider: Pick<RiderState, 'criticalPower' | 'maxSprintPower'>
): number {
  const maxSprint = Math.max(0, rider.maxSprintPower || 0);
  const cp = Math.max(0, rider.criticalPower || 0);
  const punchTarget = Math.max(
    cp * ATTACK_MIN_PUNCH_CP_RATIO,
    maxSprint * ATTACK_PUNCH_MAX_SPRINT_RATIO
  );
  return Math.round(maxSprint > 0 ? Math.min(maxSprint, punchTarget) : punchTarget);
}

/**
 * Two-stage pre-breakaway attack power:
 * 1) Punch phase (< 8m clear and >= 35% W'): 85% max sprint to snap the elastic out of the draft.
 * 2) Clearance phase (>= 8m clear or < 35% W'): 128% CP in the drops until breakaway is established.
 */
export function computeActiveAttackDecision(params: {
  rider: Pick<RiderState, 'criticalPower' | 'maxSprintPower' | 'currentGradient'>;
  clearGapM: number;
  wPrimeRatio: number;
}): { targetPower: number; posture: 'standing' | 'drops'; phase: 'punch' | 'clearance' } {
  const { rider, clearGapM, wPrimeRatio } = params;
  if (clearGapM < ATTACK_PUNCH_GAP_CLEAR_M && wPrimeRatio >= ATTACK_PUNCH_MIN_WPRIME_RATIO) {
    return {
      targetPower: computeAttackLaunchWatts(rider),
      posture: (rider.currentGradient || 0) > 0.03 || clearGapM < 4.0 ? 'standing' : 'drops',
      phase: 'punch',
    };
  }
  const clearanceRaw = rider.criticalPower * ATTACK_CLEARANCE_CP_RATIO;
  const clearanceWatts = Math.round(
    rider.maxSprintPower > 0 ? Math.min(rider.maxSprintPower, clearanceRaw) : clearanceRaw
  );
  return {
    targetPower: clearanceWatts,
    posture: 'drops',
    phase: 'clearance',
  };
}
import {
  tryClaimRaceComment,
  pickAndClaimRaceComment,
} from './commentCooldown.ts';
import {
  getEmojiCooldownSeconds,
  getEmojiDisplayDurationSeconds,
  tickRiderEmojiCooldowns,
  tryApplyDirectStatusEmoji,
  applyAiDecisionEmoji,
} from './badgeCooldown.ts';
export {
  getEmojiCooldownSeconds,
  getEmojiDisplayDurationSeconds,
  tickRiderEmojiCooldowns,
  tryApplyDirectStatusEmoji,
  applyAiDecisionEmoji,
};
import {
  calculateDraftFollowWattage,
  calculateRequiredPowerForSpeed,
  calculateSprintPower,
  computeDynamicSprintLaunchDistance,
  computeFinishLineWPrimeBudgetPower,
  FINISH_W_PRIME_TARGET_RESERVE_RATIO,
  BIKE_LENGTH,
} from './physics.ts';
import { createPeloton, hasPhenotype, isLeaderTeamRole } from './roster.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  getHighSpeedMoveUpCpRatio,
} from './pelotonPositioningConfig.ts';
import {
  GEL_ABSORPTION_DURATION_SEC,
  GEL_GLYCOGEN_FRACTION,
  MAX_GELS,
  getRiderActiveGelRemaining,
  getRiderGels,
  setRiderGels,
} from './nutrition.ts';
import { analyzeStageProfile } from './stageTactics.ts';
import { KOM_POINTS_BY_CATEGORY, SPRINT_BANNER_POINTS } from './stageRace.ts';
import {
  GROUP_RIDE_REGROUP_CHASE_Z4_RATIO,
  GROUP_RIDE_REGROUP_FRONT_Z1_RATIO,
  computeGroupRidePullWatts,
  computeGroupRideWarmupMatchWatts,
  getGroupRideOrderMeta,
  getGroupRidePullMultiplier,
} from './groupRide.ts';
import {
  CHAINGANG_ADVANCING_GAP_M,
  CHAINGANG_HALF_WHEEL_HOLD_SEC,
  CHAINGANG_REGROUP_CHASE_CP_RATIO,
  CHAINGANG_REGROUP_LEADER_CP_RATIO,
  CHAINGANG_REGROUP_WAIT_CP_RATIO,
  CHAINGANG_SPEED_DELTA_MPS,
  computeChaingangRegroupOrderIds,
  getChaingangIntensityMeta,
} from './chaingang.ts';

export interface AiPowerRampParams {
  currentPowerWatts: number;
  targetPowerWatts: number;
  dtSeconds: number;
  criticalPowerWatts: number;
  maxSprintPowerWatts?: number;
  targetRole?: TacticalRole;
  posture?: AeroPosture;
  isSprinting?: boolean;
  isBonked?: boolean;
  isCornerExit?: boolean;
  isPiloted?: boolean;
  isPacelinePullTransition?: boolean;
}

/**
 * Steps an AI cyclist's applied wattage toward `targetPowerWatts` using realistic
 * human neuromuscular & metabolic ramp physiology:
 * - Steady pacing / drafting adjustments: smooth ~2–3s ramp (prevents robotic instant lurches)
 * - Piloted leader tracking: crisp ~0.35s response on both surges and ease-offs
 * - Attacks / bridges / lead-outs: crisp ~1.2–1.6s neuromuscular surge
 * - Full sprints / standing accelerations: explosive ~1.0–1.4s launch
 * - Corner exit acceleration: crisp ~0.4s neuromuscular surge to get back up to pack speed
 * - Easing off / coasting / bonking: natural cadence roll-off & freewheel disengagement
 */
export function stepAiPowerRamp(params: AiPowerRampParams): number {
  const current = Math.max(0, Number.isFinite(params.currentPowerWatts) ? params.currentPowerWatts : 0);
  const target = Math.max(0, Number.isFinite(params.targetPowerWatts) ? params.targetPowerWatts : 0);
  const dt = Math.max(0, Number.isFinite(params.dtSeconds) ? params.dtSeconds : 0);
  if (dt <= 0) return current;

  const diff = target - current;
  if (Math.abs(diff) < 0.25) {
    return target;
  }

  const cp = Math.max(150, Number.isFinite(params.criticalPowerWatts) ? params.criticalPowerWatts : 320);
  const maxSprint = Math.max(
    cp * 1.8,
    Number.isFinite(params.maxSprintPowerWatts ?? NaN) ? (params.maxSprintPowerWatts as number) : cp * 2.5
  );
  const pilotCfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;

  let tauSec: number;
  let maxRateWps: number;

  if (diff > 0) {
    // Ramping power UP
    const isSprintSurge =
      params.isSprinting === true ||
      params.posture === 'standing' ||
      target >= maxSprint * 0.72 ||
      target >= cp * 1.75;
    const isCornerExitSurge = params.isCornerExit === true && !params.isBonked;
    const isAttackSurge =
      !isSprintSurge &&
      !isCornerExitSurge &&
      (params.targetRole === 'attack' ||
        params.targetRole === 'bridge' ||
        params.targetRole === 'follow-attack' ||
        target >= cp * 1.25);
    const isPilotedSurge =
      !isSprintSurge && !isCornerExitSurge && !isAttackSurge && params.isPiloted === true && !params.isBonked;
    const isFrontTransitionPull =
      !isSprintSurge &&
      !isCornerExitSurge &&
      !isAttackSurge &&
      !isPilotedSurge &&
      !params.isBonked &&
      params.targetRole === 'pull' &&
      params.isPacelinePullTransition === true &&
      current < target * 0.85;

    if (isCornerExitSurge) {
      // Immediate post-apex power-on kick: restores >= CP within <= 0.4s bypassing slow cruise ramps
      tauSec = 0.12;
      maxRateWps = Math.max(1100, cp * 3.2);
    } else if (isSprintSurge) {
      // Explosive standing sprint / banner launch: ~1.0–1.4s neuromuscular ramp
      tauSec = 0.38;
      maxRateWps = Math.max(780, maxSprint * 0.85);
    } else if (isAttackSurge) {
      // Attack, counter-attack, bridge, or sharp lead-out acceleration: ~1.2–1.6s ramp
      tauSec = 0.48;
      maxRateWps = Math.max(520, cp * 1.65);
    } else if (isPilotedSurge) {
      // Explicit Pilot Lock tracking: crisp response to follow domestique surges immediately
      tauSec = pilotCfg.aiRampUpTauSec;
      maxRateWps = Math.max(540, cp * 1.75);
    } else if (isFrontTransitionPull) {
      // Crisp paceline handoff transition onto the front: prevents 2-3s wattage lag on swing-off
      tauSec = 0.42;
      maxRateWps = Math.max(380, cp * 1.15);
    } else {
      // Steady peloton pacing, draft closing, rotating onto front: ~2.0–3.0s smooth ramp
      tauSec = 0.90;
      maxRateWps = Math.max(175, cp * 0.62);
    }
  } else {
    // Ramping power DOWN
    const isCoasting = target <= 25 || params.posture === 'super-tuck';
    if (isCoasting) {
      // Stopping pedaling / tucking into descent freewheel: quick ~0.8–1.2s decay
      tauSec = 0.35;
      maxRateWps = Math.max(550, cp * 1.65);
    } else if (params.isBonked) {
      // Bonk / acute glycogen depletion fade
      tauSec = 0.45;
      maxRateWps = Math.max(450, cp * 1.35);
    } else if (params.isPiloted === true) {
      // Explicit Pilot Lock ease-off: quick roll-off so leader tucks back onto pilot wheel smoothly
      tauSec = pilotCfg.aiRampDownTauSec;
      maxRateWps = Math.max(520, cp * 1.65);
    } else {
      // Normal easing off into draft or rotating off the front: ~1.8–2.5s smooth roll-off
      tauSec = 0.72;
      maxRateWps = Math.max(240, cp * 0.82);
    }
  }

  const expFactor = 1 - Math.exp(-dt / tauSec);
  const rawStep = diff * expFactor;
  const maxStep = maxRateWps * dt;
  const clampedStep =
    diff > 0 ? Math.min(rawStep, maxStep, diff) : Math.max(rawStep, -maxStep, diff);

  const next = Math.max(0, current + clampedStep);
  if (target === 0 && next < 2.0) return 0;
  return Math.abs(target - next) < 0.25 ? target : next;
}

export function createInitialRiders(playerRiderId?: string): RiderState[] {
  return createPeloton(playerRiderId || "pro-tadej-pogacar");
}

export function getRiderActiveBadgeEmoji(rider: RiderState): string | null {
  const isBrokenHarmony =
    rider.raceMode === 'team' &&
    !(rider.isPlayer && rider.isTrainerControlled !== false) &&
    rider.posture !== 'super-tuck' &&
    ((rider.harmony !== undefined && rider.harmony < 35) ||
      (rider.harmony !== undefined && rider.harmony < 50 && rider.targetRole === 'pull'));
  return rider.statusEmoji || (isBrokenHarmony ? '😠' : null);
}

function findNextUpcomingBanner(
  banners: readonly CourseBanner[],
  type: 'sprint' | 'kom',
  minDistanceMeters: number,
  inclusive = false
): CourseBanner | undefined {
  let best: CourseBanner | undefined;
  for (let i = 0; i < banners.length; i++) {
    const b = banners[i];
    if (b.type !== type) continue;
    const distM = b.distanceKm * 1000;
    if (inclusive ? distM < minDistanceMeters : distM <= minDistanceMeters) continue;
    if (!best || b.distanceKm < best.distanceKm) {
      best = b;
    }
  }
  return best;
}

export function getBannerTotalPointsPlaces(banner: { type: 'sprint' | 'kom'; category?: string }): number {
  if (banner.type === 'sprint') {
    return SPRINT_BANNER_POINTS.length;
  }
  const cat = (banner.category || 'cat3') as KomCategory;
  return KOM_POINTS_BY_CATEGORY[cat]?.length ?? 3;
}

export function getRemainingBannerPointsPlaces(
  banner: { type: 'sprint' | 'kom'; category?: string; distanceKm: number },
  allRiders: Pick<RiderState, 'distance'>[]
): number {
  const totalPlaces = getBannerTotalPointsPlaces(banner);
  const bannerMeters = banner.distanceKm * 1000;
  let crossedCount = 0;
  for (let i = 0; i < allRiders.length; i++) {
    if (allRiders[i].distance >= bannerMeters) {
      crossedCount++;
    }
  }
  return Math.max(0, totalPlaces - crossedCount);
}

function startBannerContestSprint(rider: RiderState, banner: CourseBanner): void {
  rider.contestingBannerId = banner.id;
  rider.contestingBannerDistanceMeters = banner.distanceKm * 1000;
  rider.contestingBannerType = banner.type;
  rider.postBannerDriftRemainingSec = undefined;
}

function clearBannerContestSprint(rider: RiderState): void {
  rider.contestingBannerId = undefined;
  rider.contestingBannerDistanceMeters = undefined;
  rider.contestingBannerType = undefined;
}

export function isNonBreakawayBannerContestSprint(
  rider: Pick<RiderState, 'contestingBannerId' | 'stageJob' | 'playerOrderedBreakaway'>
): boolean {
  return Boolean(
    rider.contestingBannerId &&
      rider.stageJob !== 'breakaway' &&
      !rider.playerOrderedBreakaway
  );
}

/**
 * Computes the progressive attack likelihood multiplier based on race progress:
 * - 0% to 10%: Very low (~0.10x to 0.18x)
 * - 10% to 25%: Low (~0.18x to 0.35x). Restricted to breakaway job riders in team/stage races.
 * - 25% to 50%: Smoothly ramping (~0.35x to 0.75x)
 * - 50% to 75%: Moderate-high (~0.75x to 1.35x)
 * - 75% to 90%: High (~1.35x to 1.90x)
 * - 90% to 100%: Very high (~2.0x to 2.5x)
 */
export function getRaceProgressAttackMultiplier(
  raceProgress: number,
  isTeamFirstQuarter: boolean,
  isBreakawayJob: boolean
): number {
  if (isTeamFirstQuarter && !isBreakawayJob) {
    return 0.0;
  }
  const p = Math.max(0, Math.min(1, raceProgress));
  if (p < 0.10) {
    return 0.10 + (p / 0.10) * 0.08;
  }
  if (p < 0.25) {
    return 0.18 + ((p - 0.10) / 0.15) * 0.17;
  }
  if (p < 0.50) {
    return 0.35 + ((p - 0.25) / 0.25) * 0.40;
  }
  if (p < 0.75) {
    return 0.75 + ((p - 0.50) / 0.25) * 0.60;
  }
  if (p < 0.90) {
    return 1.35 + ((p - 0.75) / 0.15) * 0.55;
  }
  return 1.90 + ((p - 0.90) / 0.10) * 0.60;
}

/**
 * Computes the attack likelihood factor from group harmony:
 * - High harmony (>= 75): 0.15x (riders are much less likely to attack if in a harmonious group)
 * - Moderate harmony (40 - 74): 0.25x -> 0.85x
 * - Broken harmony (< 40): 1.0x (full progressive attack rate applies)
 * - Collapsed harmony (<= 15): 1.35x (riders are frustrated and itching to attack)
 */
export function getGroupHarmonyAttackFactor(groupHarmony: number | undefined): number {
  const harmony = typeof groupHarmony === 'number' && Number.isFinite(groupHarmony) ? groupHarmony : 100;
  if (harmony >= 75) {
    return 0.15;
  }
  if (harmony >= 40) {
    const t = (75 - harmony) / 35;
    return 0.20 + t * 0.75;
  }
  if (harmony > 15) {
    return 1.0 + ((40 - harmony) / 25) * 0.25;
  }
  return 1.35;
}

/**
 * Returns true only when a rider is actively controlled by a human trainer/input
 * (`isPlayer === true` and `isTrainerControlled !== false`).
 * In AI Simulation Mode (`isPlayer === true` with `isTrainerControlled === false`),
 * the chosen rider rides as an AI rider and participates in all AI tactics/physiology.
 */
export function isHumanControlledRider(
  rider: Pick<RiderState, 'isPlayer' | 'isTrainerControlled'>
): boolean {
  return Boolean(rider.isPlayer && rider.isTrainerControlled !== false);
}

/**
 * Returns true if an attacking domestique is early in the race (< 50%) and already
 * several minutes behind on GC (>= 120s), making them low-threat for the peloton/GC.
 */
export function isLowThreatEarlyGcDomestique(
  attacker: RiderState,
  raceProgress?: number
): boolean {
  if (isHumanControlledRider(attacker) || attacker.teamRole !== 'domestique') return false;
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
  if (rider.stageJob === 'lead-out') {
    score += 1200 - Math.min(400, ((rider.leadOutOrder ?? 3) - 1) * 80);
  } else if (hasLeadOutPhenotype(rider)) {
    score += 1000;
  } else if (
    hasPhenotype(rider, 'rouleur') ||
    hasPhenotype(rider, 'puncheur') ||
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
    (m) =>
      m.team === teamName &&
      (isLeaderTeamRole(m.teamRole) || Boolean(m.isProtectedSprinter)) &&
      !m.hasFinished &&
      !m.isBonked
  );
  if (squadLeaders.length === 0) return focusedUserTeammate;

  const refDistance = focusedUserTeammate?.distance ?? squadLeaders[0].distance;
  const nextSprint = findNextUpcomingBanner(upcomingBanners, 'sprint', refDistance - 50, true);
  const distToSprintM = nextSprint ? nextSprint.distanceKm * 1000 - refDistance : Infinity;
  const distToFinishM = Math.max(0, totalDistanceKm * 1000 - refDistance);
  const sprintContext = distToSprintM <= 3500 || distToFinishM <= 4500;

  if (sprintContext) {
    const explicitProtected = squadLeaders.find((l) => Boolean(l.isProtectedSprinter));
    if (explicitProtected) return explicitProtected;
    const sprintLeader = squadLeaders.find(
      (l) => l.teamTarget === 'sprint' || hasPhenotype(l, 'sprinter') || l.archetype === 'sprinter'
    );
    if (sprintLeader) return sprintLeader;
  }

  if (
    focusedUserTeammate &&
    (isLeaderTeamRole(focusedUserTeammate.teamRole) || Boolean(focusedUserTeammate.isProtectedSprinter)) &&
    squadLeaders.some((l) => l.id === focusedUserTeammate.id)
  ) {
    return focusedUserTeammate;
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
  maxTrainSize: number = 2,
  includeHumanControlled: boolean = false
): RiderState[] {
  if (!teamName) return [];
  const eligible = groupRiders.filter((m) => {
    if (
      m.team !== teamName ||
      m.teamRole !== 'domestique' ||
      (!includeHumanControlled && isHumanControlledRider(m)) ||
      m.isBonked ||
      m.hasFinished
    ) {
      return false;
    }
    if (m.isPullOrderRecovering) return false;
    const wRatio = m.wPrimeMax && m.wPrimeMax > 0 ? m.wPrimeBal / m.wPrimeMax : 1.0;
    return wRatio >= 0.20;
  });

  const effectiveScore = (r: RiderState): number =>
    getLeadOutPriorityScore(r) + (includeHumanControlled && r.isPlayer && r.isTrainerControlled ? 1000 : 0);

  return [...eligible]
    .sort((a, b) => effectiveScore(b) - effectiveScore(a) || a.bib - b.bib)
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
  const riderById = getRiderByIdMap(riders);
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
 * In the first 25% of a Team/Stage race, only riders rated in the top 10 of the field
 * trigger chasing; non-top-10 early attackers are left to breakaway contenders.
 */
export function isDangerousAttacker(
  attacker: RiderState,
  raceProgress?: number,
  allRiders?: RiderState[]
): boolean {
  const activeRoute = getActiveRoute();
  const totalDistKm = activeRoute?.totalDistanceKm ?? 48.5;
  const totalDistMeters = Math.max(1000, totalDistKm * 1000);
  const progress = raceProgress ?? Math.max(0, Math.min(1, attacker.distance / totalDistMeters));

  if (attacker.raceMode === 'team' && totalDistKm > 10 && progress < 0.25) {
    return (
      isTopTenRatedInField(attacker, allRiders) ||
      (isLeaderTeamRole(attacker.teamRole) &&
        attacker.gcRank != null &&
        attacker.gcRank <= 10 &&
        (attacker.gcTimeGapSeconds ?? 0) < 120)
    );
  }

  if (isHumanControlledRider(attacker)) return true;
  if (isLowThreatEarlyGcDomestique(attacker, progress)) return false;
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

function activatePlayerOrderedBreakaway(rider: RiderState): void {
  if (!rider.playerOrderedBreakaway) {
    rider.preBreakStageJob = rider.stageJob;
    rider.playerOrderedBreakaway = true;
    rider.playerOrderedBreakawayHasSeparated = false;
    rider.stageJob = 'breakaway';
  }
}

function resetPlayerOrderedBreakaway(rider: RiderState): void {
  if (!rider.playerOrderedBreakaway) return;
  rider.stageJob = rider.preBreakStageJob;
  rider.preBreakStageJob = undefined;
  rider.playerOrderedBreakaway = false;
  rider.playerOrderedBreakawayHasSeparated = false;
}

function syncPlayerOrderedBreakawayLifecycle(
  rider: RiderState,
  allRiders: RiderState[],
  lookup: PelotonGroupLookup,
  myGroupIdx: number
): boolean {
  if (!rider.playerOrderedBreakaway) return false;
  if (rider.hasFinished || !rider.team || myGroupIdx === -1) return false;

  let playerAnchor: RiderState | undefined;
  let leaderAnchor: RiderState | undefined;
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.team !== rider.team || r.hasFinished) continue;
    if (!playerAnchor && r.isPlayer) playerAnchor = r;
    if (!leaderAnchor && r.teamRole === 'leader') leaderAnchor = r;
  }
  const catchAnchor = playerAnchor ?? leaderAnchor;
  if (!catchAnchor) return false;

  const catchGroupIdx = lookup.groupIdxByRiderId.get(catchAnchor.id) ?? -1;
  if (catchGroupIdx === -1) return false;

  if (myGroupIdx < catchGroupIdx) {
    rider.playerOrderedBreakawayHasSeparated = true;
    return false;
  }

  const isStillLaunching = rider.targetRole === 'attack' || rider.targetRole === 'bridge';
  if (rider.playerOrderedBreakawayHasSeparated || !isStillLaunching) {
    resetPlayerOrderedBreakaway(rider);
    return true;
  }
  return false;
}

export function isLateRaceLeaderDeferenceWindow(raceProgress: number, distToGoMeters: number): boolean {
  return raceProgress >= 0.50 || distToGoMeters <= 15000;
}

function getDomestiqueProtectedOrTeamLeader(
  rider: RiderState,
  allRiders: RiderState[]
): RiderState | undefined {
  if (rider.raceMode !== 'team' || rider.teamRole !== 'domestique' || !rider.team) {
    return undefined;
  }
  let primaryLeader: RiderState | undefined;
  let protectedLeader: RiderState | undefined;
  for (let i = 0; i < allRiders.length; i++) {
    const m = allRiders[i];
    if (m.id === rider.id || m.team !== rider.team) continue;
    if (!primaryLeader && m.teamRole === 'leader') primaryLeader = m;
    if (!protectedLeader) {
      if (rider.stageJob === 'protect-leader' && m.teamRole === 'leader') protectedLeader = m;
      else if (rider.stageJob === 'protect-secondary' && m.teamRole === 'secondary-leader') protectedLeader = m;
      else if (rider.stageJob === 'protect-third' && m.teamRole === 'third-leader') protectedLeader = m;
    }
  }
  return protectedLeader ?? primaryLeader;
}

export interface ProtectedLeaderWheelGlueResult {
  protectorId: string;
  targetPower: number;
  posture: AeroPosture;
  wheelGapM: number;
  isPiloted?: boolean;
}

/**
 * Computes longitudinal wheel-glue catch-up power when an AI team leader is riding
 * behind their protecting domestique (human Career/Team domestique or AI protector)
 * or actively locked onto a human domestique via `[5] Pilot`.
 */
export function computeProtectedLeaderWheelGlueDecision(
  rider: RiderState,
  allRiders: RiderState[]
): ProtectedLeaderWheelGlueResult | null {
  if (
    isHumanControlledRider(rider) ||
    !isLeaderTeamRole(rider.teamRole) ||
    !rider.team ||
    rider.hasFinished ||
    rider.isBonked ||
    (rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE')
  ) {
    return null;
  }

  const glueCfg = PELOTON_POSITIONING_CONFIG.protectedLeaderGlue;
  const pilotCfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;

  // Priority 0: Explicit [5] Pilot Lock behind human domestique
  if (rider.pilotedByRiderId) {
    let pilot: RiderState | null = null;
    for (let i = 0; i < allRiders.length; i++) {
      const m = allRiders[i];
      if (m.id === rider.pilotedByRiderId) {
        const dAhead = m.distance - rider.distance;
        if (
          m.team === rider.team &&
          !m.hasFinished &&
          !m.isBonked &&
          dAhead >= -pilotCfg.overshootMaxEaseBackM &&
          dAhead <= pilotCfg.hardReleaseMaxLongM + 0.5
        ) {
          pilot = m;
        }
        break;
      }
    }

    if (pilot) {
      const centerGapM = pilot.distance - rider.distance;
      const wheelGapM = Math.max(0, centerGapM - BIKE_LENGTH);
      const pilotSpeed = Math.max(0, pilot.speed || 0);
      const riderSpeed = Math.max(0, rider.speed || 0);
      const gradient = rider.currentGradient ?? 0;

      // Active overshoot ease-back when pack compression nudges the leader past the pilot's wheel,
      // vs. crisp surge-responsive catch-up when behind the pilot.
      let targetSpeedOffsetMps: number;
      let accelTauSec: number = pilotCfg.aiCatchupAccelTauSec;

      if (centerGapM < 0) {
        const aheadM = -centerGapM;
        const easeBackDrop = Math.min(
          pilotCfg.aiEaseBackMaxDropMps,
          0.45 + aheadM * pilotCfg.aiEaseBackGain
        );
        targetSpeedOffsetMps = -easeBackDrop;
        accelTauSec = 0.34;
      } else if (centerGapM < BIKE_LENGTH + 0.08) {
        targetSpeedOffsetMps = -Math.min(
          0.65,
          Math.max(0, (BIKE_LENGTH + 0.08 - centerGapM) * 0.55)
        );
        accelTauSec = 0.36;
      } else {
        const pilotCp = Math.max(150, pilot.criticalPower || 320);
        const pilotSurgeFeedforwardMps =
          pilot.power > pilotCp * 1.02
            ? Math.min(0.65, ((pilot.power - pilotCp) / pilotCp) * 1.1)
            : 0;
        const gapBoostMps =
          Math.max(0, wheelGapM - pilotCfg.aiCatchupMinWheelGapM) * pilotCfg.aiCatchupGapGain;
        targetSpeedOffsetMps = Math.max(
          0,
          Math.min(pilotCfg.aiCatchupMaxBoostMps, gapBoostMps + pilotSurgeFeedforwardMps)
        );
      }

      const targetSpeedMps = Math.max(1.4, pilotSpeed + targetSpeedOffsetMps);
      const totalMassKg = Math.max(45, (rider.weightKg || 70) + (rider.bikeWeightKg || 7.2));
      const reqWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: Math.max(1.4, riderSpeed),
        targetSpeedMps,
        totalMassKg,
        gradient,
        cdaBase: rider.cdaBase,
        draftReduction: centerGapM < 0 ? 0 : rider.draftBenefit,
        posture: centerGapM < 0 ? 'hoods' : 'drops',
        crr: rider.currentCrr,
        accelTimeConstantSec: accelTauSec,
      });

      const wPrimeRatio = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 0.5;
      const glycogenLow =
        typeof rider.glycogenPercent === 'number' &&
        Number.isFinite(rider.glycogenPercent) &&
        rider.glycogenPercent <= pilotCfg.bonkSafeGlycogenFloorPct;
      const maxCpMult =
        glycogenLow || wPrimeRatio < pilotCfg.bonkSafeWPrimeFloor
          ? 0.96
          : wPrimeRatio < 0.15
          ? pilotCfg.aiCatchupMaxCpRatioLow
          : wPrimeRatio < 0.35
          ? pilotCfg.aiCatchupMaxCpRatioMid
          : pilotCfg.aiCatchupMaxCpRatioHealthy;
      const maxAllowedWatts = Math.min(
        rider.maxSprintPower || rider.criticalPower * 2.5,
        Math.round(rider.criticalPower * maxCpMult)
      );

      // When clearly ahead of the pilot on flat/rolling/downhill terrain, allow freewheel/soft-pedal
      // so the leader slides smoothly back behind the domestique's wheel instead of drifting away.
      let targetPower = Math.max(0, Math.min(maxAllowedWatts, Math.round(reqWatts)));
      if (centerGapM < -0.35 && gradient < 0.04) {
        const softCapWatts = Math.round(rider.criticalPower * 0.42);
        targetPower = Math.min(targetPower, softCapWatts);
      }

      return {
        protectorId: pilot.id,
        targetPower,
        posture:
          centerGapM < 0
            ? 'hoods'
            : targetPower > rider.criticalPower * 1.05
            ? 'drops'
            : 'hoods',
        wheelGapM,
        isPiloted: true,
      };
    }
  }

  const desiredProtectJob =
    rider.teamRole === 'leader'
      ? 'protect-leader'
      : rider.teamRole === 'secondary-leader'
      ? 'protect-secondary'
      : rider.teamRole === 'third-leader'
      ? 'protect-third'
      : null;

  let protector: RiderState | null = null;
  if (rider.protectTargetKey) {
    for (let i = 0; i < allRiders.length; i++) {
      const m = allRiders[i];
      if (m.id === rider.protectTargetKey) {
        const dAhead = m.distance - rider.distance;
        if (
          m.team === rider.team &&
          !m.hasFinished &&
          !m.isBonked &&
          m.pacelinePhase !== 'rotating-off' &&
          m.targetRole !== 'recover' &&
          dAhead >= glueCfg.acquireLongMinM &&
          dAhead <= glueCfg.aiCatchupMaxDistM
        ) {
          protector = m;
        }
        break;
      }
    }
  }

  if (!protector) {
    let bestHumanDist = Infinity;
    let bestAiDist = Infinity;
    let bestHuman: RiderState | null = null;
    let bestAi: RiderState | null = null;
    for (let i = 0; i < allRiders.length; i++) {
      const m = allRiders[i];
      if (
        m.id === rider.id ||
        m.team !== rider.team ||
        m.teamRole !== 'domestique' ||
        m.hasFinished ||
        m.isBonked ||
        m.pacelinePhase === 'rotating-off' ||
        m.targetRole === 'recover' ||
        m.isPullOrderRecovering
      ) {
        continue;
      }
      const dAhead = m.distance - rider.distance;
      if (dAhead < glueCfg.acquireLongMinM || dAhead > glueCfg.aiCatchupMaxDistM) continue;
      const isHumanProt =
        m.isPlayer &&
        (m.careerProtectedLeaderId === rider.id ||
          (desiredProtectJob !== null && m.stageJob === desiredProtectJob));
      const isMatchingAiProt = desiredProtectJob !== null && m.stageJob === desiredProtectJob;
      if (isHumanProt && dAhead < bestHumanDist) {
        bestHumanDist = dAhead;
        bestHuman = m;
      } else if (isMatchingAiProt && dAhead < bestAiDist) {
        bestAiDist = dAhead;
        bestAi = m;
      }
    }
    protector = bestHuman ?? bestAi;
  }

  if (!protector) return null;

  const centerGapM = protector.distance - rider.distance;
  const wheelGapM = Math.max(0, centerGapM - BIKE_LENGTH);
  const speedDeficitMps = (protector.speed || 0) - (rider.speed || 0);
  if (wheelGapM <= glueCfg.aiCatchupMinWheelGapM && speedDeficitMps <= 0.20) {
    return null;
  }

  const catchupBoostMps = Math.max(0, Math.min(2.0, Math.max(0, wheelGapM - 0.35) * 0.60));
  const targetSpeedMps = Math.max(rider.speed || 0, (protector.speed || 0) + catchupBoostMps);
  const totalMassKg = Math.max(45, (rider.weightKg || 70) + (rider.bikeWeightKg || 7.2));
  const reqWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: Math.max(1.4, rider.speed || 0),
    targetSpeedMps: Math.max(1.4, targetSpeedMps),
    totalMassKg,
    gradient: rider.currentGradient ?? 0,
    cdaBase: rider.cdaBase,
    draftReduction: rider.draftBenefit,
    posture: 'drops',
    crr: rider.currentCrr,
    accelTimeConstantSec: 1.0,
  });

  const wPrimeRatio = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 0.5;
  const maxCpMult =
    wPrimeRatio < 0.20
      ? 1.05
      : wPrimeRatio < 0.40
      ? 1.22
      : glueCfg.aiCatchupMaxCpRatio;
  const maxAllowedWatts = Math.min(
    rider.maxSprintPower || rider.criticalPower * 2.5,
    Math.round(rider.criticalPower * maxCpMult)
  );
  const targetPower = Math.max(0, Math.min(maxAllowedWatts, Math.round(reqWatts)));
  return {
    protectorId: protector.id,
    targetPower,
    posture: targetPower > rider.criticalPower * 1.05 ? 'drops' : 'hoods',
    wheelGapM,
    isPiloted: false,
  };
}

function isGroup2DomestiqueBehindGroup1Leader(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  myGroupIdx: number,
  lookup?: PelotonGroupLookup
): boolean {
  if (
    rider.raceMode !== 'team' ||
    rider.teamRole !== 'domestique' ||
    !rider.team ||
    rider.playerOrderedBreakaway ||
    myGroupIdx <= 0
  ) {
    return false;
  }
  const leader = getDomestiqueProtectedOrTeamLeader(rider, allRiders);
  if (!leader || leader.hasFinished) return false;
  const leaderGroupIdx = lookup
    ? (lookup.groupIdxByRiderId.get(leader.id) ?? -1)
    : groups.findIndex((g) => g.riderIds.includes(leader.id));
  return leaderGroupIdx === 0;
}

function findActiveSameGroupLeaderToDeferTo(
  rider: RiderState,
  myGroupRiders: RiderState[],
  allRiders: RiderState[],
  protectedLeader: RiderState | undefined,
  distToGoMeters: number
): RiderState | undefined {
  if (
    rider.raceMode !== 'team' ||
    rider.teamRole !== 'domestique' ||
    !rider.team ||
    isHumanControlledRider(rider)
  ) {
    return undefined;
  }
  const nearbyLeaderRangeM = distToGoMeters <= 1200 ? 40 : 0;
  const isCandidateInRange = (m: RiderState): boolean =>
    myGroupRiders.some((g) => g.id === m.id) ||
    (nearbyLeaderRangeM > 0 && Math.abs(m.distance - rider.distance) <= nearbyLeaderRangeM);

  if (
    protectedLeader &&
    protectedLeader.id !== rider.id &&
    !protectedLeader.hasFinished &&
    !protectedLeader.isBonked &&
    isCandidateInRange(protectedLeader)
  ) {
    return protectedLeader;
  }
  const rolePriority = (role?: RiderState['teamRole']): number => {
    if (role === 'leader') return 3;
    if (role === 'secondary-leader') return 2;
    if (role === 'third-leader') return 1;
    return 0;
  };
  let bestLeader: RiderState | undefined;
  let bestPriority = 0;
  const pool = nearbyLeaderRangeM > 0 ? allRiders : myGroupRiders;
  for (let i = 0; i < pool.length; i++) {
    const m = pool[i];
    if (m.id === rider.id || m.team !== rider.team || m.hasFinished || m.isBonked) continue;
    if (!isCandidateInRange(m)) continue;
    const prio = rolePriority(m.teamRole);
    if (prio > bestPriority) {
      bestPriority = prio;
      bestLeader = m;
    }
  }
  return bestLeader;
}

export function shouldProtectorDropBack(
  rider: RiderState,
  protectedLeader: RiderState | undefined,
  lookup: PelotonGroupLookup,
  groups: PelotonGroup[],
  myGroupIdxGlobal: number,
  isSolo: boolean,
  distToGoMeters: number
): boolean {
  if (rider.playerOrderedBreakaway) return false;
  if (!protectedLeader || protectedLeader.hasFinished || distToGoMeters <= 800) return false;
  const protectedGroupIdx = lookup.groupIdxByRiderId.get(protectedLeader.id) ?? -1;

  if (protectedGroupIdx !== -1 && myGroupIdxGlobal !== -1 && myGroupIdxGlobal < protectedGroupIdx) {
    const myGroup = groups[myGroupIdxGlobal];
    const protectedGroup = groups[protectedGroupIdx];
    let myGroupTail = rider.distance;
    if (myGroup) {
      const gRiders = lookup.groupRidersByIdx[myGroupIdxGlobal];
      let minDist = Infinity;
      for (let i = 0; i < gRiders.length; i++) {
        if (gRiders[i].distance < minDist) minDist = gRiders[i].distance;
      }
      if (Number.isFinite(minDist)) myGroupTail = minDist;
    }
    const interGroupGap = myGroupTail - (protectedGroup?.leadDistance ?? protectedLeader.distance);
    if (interGroupGap >= 24.0) {
      return true;
    }
    if (isSolo && interGroupGap < 16.0) {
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
    const protectedGroupRiders = lookup.groupRidersByIdx[protectedGroupIdx];
    const packPeers = protectedGroupRiders
      .filter(
        (r) =>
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
      return (
        Math.abs(other.gcRank - rider.gcRank) <= 4 ||
        other.gcRank <= 3 ||
        (rider.gcRank <= 10 &&
          other.gcRank <= 10 &&
          isLeaderTeamRole(other.teamRole) &&
          (other.gcTimeGapSeconds ?? 0) < 120)
      );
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
  if (!attacker || attacker.attackReactionTargetId || isNonBreakawayBannerContestSprint(attacker)) {
    return { isDangerous: false, reactingRiderIds: [], reactingRiderNames: [] };
  }

  const activeRoute = getActiveRoute();
  const totalDistKm = totalDistanceKm ?? activeRoute?.totalDistanceKm ?? 48.5;
  const raceProgress = Math.max(0, Math.min(1, attacker.distance / Math.max(1000, totalDistKm * 1000)));
  const isTeamFirstQuarter = attacker.raceMode === 'team' && totalDistKm > 10 && raceProgress < 0.25;
  const attackerIsTop10 = isTopTenRatedInField(attacker, allRiders);
  const isDangerous = isDangerousAttacker(attacker, raceProgress, allRiders);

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

  // Low-threat / GC-distant early domestiques or non-top-10 first-25% attackers:
  // peloton lets them slip away cleanly; only riders holding 'breakaway' instructions may jump to join.
  if (!isDangerous) {
    const allowBreakawayJoin =
      attackerGroup &&
      ((isTeamFirstQuarter && !attackerIsTop10) || isLowThreatEarlyGcDomestique(attacker, raceProgress));
    if (allowBreakawayJoin && attackerGroup) {
      const breakReactors = allRiders
        .filter((r) => {
          if (!attackerGroup!.riderIds.includes(r.id)) return false;
          if (r.id === attackerId || isHumanControlledRider(r) || r.isBonked) return false;
          if (r.team && r.team === attacker.team) return false;
          if (r.stageJob !== 'breakaway') return false;
          const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
          if (wRatio < 0.55) return false;
          if (r.attackCooldown && r.attackCooldown > 0) return false;
          if (r.raceMode === 'team' && r.team) {
            const myGrpIdx = groups.findIndex((g) => g.id === attackerGroup!.id);
            const teamBusy = allRiders.some((m) => {
              if (m.id === r.id || m.team !== r.team || m.hasFinished) return false;
              if (m.targetRole === 'attack' || m.targetRole === 'bridge' || m.targetRole === 'follow-attack') return true;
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
        reactor.attackReactionTargetId = attacker.id;
        reactor.followTargetId = attacker.id;
        if (forceJump) {
          reactor.targetRole = 'follow-attack';
          reactor.posture = 'drops';
          reactor.chaseCommitTimer = 8.0;
          reactor.targetPower = calculateTacticalWattage(reactor, 'follow-attack', allRiders, groups).calculatedWatts;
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

  const attackerGroupIdx = groups.findIndex((g) => g.id === attackerGroup!.id);
  const attackerDistToGoMeters = Math.max(0, totalDistKm * 1000 - attacker.distance);
  const isLateRaceAttackResponseWindow = isLateRaceLeaderDeferenceWindow(raceProgress, attackerDistToGoMeters);
  const attackerGroupRiders = allRiders.filter((r) => attackerGroup!.riderIds.includes(r.id));

  // Candidates to react: non-teammates in the group who aren't the attacker or player
  const candidates = allRiders.filter((r) => {
    if (!attackerGroup!.riderIds.includes(r.id)) return false;
    if (r.id === attackerId || isHumanControlledRider(r) || r.isBonked) return false;
    if (r.team && r.team === attacker.team) return false;

    const isG2WheelMarker =
      isLateRaceAttackResponseWindow &&
      isGroup2DomestiqueBehindGroup1Leader(r, allRiders, groups, attackerGroupIdx);

    // Team Race cohesion: if this candidate already has a teammate attacking, bridging, following, or ahead in a front group,
    // keep them back in the group (unless final 20%, their own team leader is stuck behind, or they are a late-race Group 2
    // domestique marking rival counter-attacks while their leader is in Group 1)
    if (r.raceMode === 'team' && r.team) {
      const myGrpIdx = attackerGroupIdx;
      const myLeader = allRiders.find((m) => m.team === r.team && m.teamRole === 'leader');
      const leaderGrpIdx = myLeader ? groups.findIndex((g) => g.riderIds.includes(myLeader.id)) : -1;
      const isLeaderBehind = Boolean(myLeader && leaderGrpIdx > 0 && !myLeader.hasFinished);
      const teammateInGroupAlreadyMarking = attackerGroupRiders.some(
        (m) =>
          m.id !== r.id &&
          m.team === r.team &&
          !m.hasFinished &&
          (m.attackReactionTargetId === attacker.id ||
            m.followTargetId === attacker.id ||
            m.targetRole === 'follow-attack')
      );
      if (isG2WheelMarker) {
        if (teammateInGroupAlreadyMarking && !forceJump) return false;
      } else {
        const teammateBusyOrAhead = allRiders.some((m) => {
          if (m.id === r.id || m.team !== r.team || m.hasFinished) return false;
          if (m.targetRole === 'attack' || m.targetRole === 'bridge' || m.targetRole === 'follow-attack') return true;
          const mGrpIdx = groups.findIndex((g) => g.riderIds.includes(m.id));
          return myGrpIdx > 0 && mGrpIdx !== -1 && mGrpIdx < myGrpIdx;
        });
        if (teammateBusyOrAhead && raceProgress < 0.80 && !isLeaderBehind && !forceJump) {
          return false;
        }
      }
    }
    return true;
  });

  const isTeamPeloton = isTeamPelotonGroup(attackerGroupRiders);
  const controllingPacerIds = isTeamPeloton
    ? getDesignatedControllingPacerIdsForGroup(attackerGroup!, allRiders, groups)
    : new Set<string>();

  // 1. Rivals & top contenders (or in multi-team pelotons: leaders & marking specialists) jump to follow the wheel
  const attackerRating = attacker.rating ?? 40.0;
  const group2WheelMarkers = candidates.filter((r) => {
    if (
      !isLateRaceAttackResponseWindow ||
      !isGroup2DomestiqueBehindGroup1Leader(r, allRiders, groups, attackerGroupIdx)
    ) {
      return false;
    }
    const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
    const offChaseCooldown = !r.chaseCooldown || r.chaseCooldown <= 0;
    return wRatio >= 0.45 && offChaseCooldown;
  });

  const potentialJumpers = candidates.filter((r) => {
    const wRatio = (r.wPrimeMax && r.wPrimeMax > 0) ? r.wPrimeBal / r.wPrimeMax : 1.0;
    if (wRatio < 0.60) return false;

    if (isTeamFirstQuarter && !attackerIsTop10 && r.stageJob !== 'breakaway') {
      return false;
    }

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
        return (
          isMarkedRivalForJob(r, attacker) ||
          (isTeamFirstQuarter && attackerIsTop10) ||
          (r.stageJob === 'protect-gc' && raceProgress >= 0.85)
        );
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
  const selectedIds = new Set(selectedJumpers.map((j) => j.id));
  const markedG2Teams = new Set<string>();
  // Up to 1 late-race Group 2 wheel-marking domestique per team whose leader is in Group 1
  // jumps onto rival counter-attacks out of Group 2 (prioritizing protectors and freshest W').
  group2WheelMarkers.sort((a, b) => {
    const aProt = a.stageJob === 'protect-leader' ? 1 : 0;
    const bProt = b.stageJob === 'protect-leader' ? 1 : 0;
    if (bProt !== aProt) return bProt - aProt;
    return (b.wPrimeBal / Math.max(1, b.wPrimeMax)) - (a.wPrimeBal / Math.max(1, a.wPrimeMax));
  });
  for (const marker of group2WheelMarkers) {
    if (selectedIds.has(marker.id)) continue;
    if (marker.team && markedG2Teams.has(marker.team)) continue;
    selectedJumpers.push(marker);
    selectedIds.add(marker.id);
    if (marker.team) markedG2Teams.add(marker.team);
  }

  let groupSpokeThisEvent = !!(attackerGroup.chatterCooldown && attackerGroup.chatterCooldown > 0);

  for (const jumper of selectedJumpers) {
    const isG2MarkerJumper = group2WheelMarkers.some((m) => m.id === jumper.id);
    const ratingFactor = Math.min(0.35, Math.max(0, ((jumper.rating ?? 35) - 35) * 0.03));
    const jumpProb = isG2MarkerJumper ? 0.90 : 0.55 + ratingFactor;
    if (forceJump || Math.random() < jumpProb) {
      jumper.attackReactionTargetId = attacker.id;
      jumper.followTargetId = attacker.id;
      if (forceJump) {
        jumper.targetRole = 'follow-attack';
        jumper.posture = 'drops';
        jumper.chaseCommitTimer = 8.0;
        jumper.targetPower = calculateTacticalWattage(jumper, 'follow-attack', allRiders, groups).calculatedWatts;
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
        // 1-3 second randomized reaction delay before entering follow-attack (snappier for Group 2 markers)
        jumper.attackReactionDelay = isG2MarkerJumper
          ? 0.6 + Math.random() * 0.9
          : 1.0 + Math.random() * 2.0;
        jumper.statusEmoji = '⚡';
        jumper.statusEmojiTimer = 2.0;
      }
      reactingRiderIds.push(jumper.id);
      reactingRiderNames.push(jumper.name);
    }
  }

  // 2. Attack-follow response:
  // In a multi-team peloton, keep pack domestiques & protectors sheltered; only marking specialists
  // follow dangerous rivals and 1-2 controlling pacers step onto the front smoothly without exploding the bunch.
  // In smaller groups or non-team races, responders enter follow-attack to catch the wheel.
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
        (isMarkedRivalForJob(chaser, attacker) || (isTeamFirstQuarter && attackerIsTop10));

      if (isMarkerMatch && wRatio >= 0.45 && offChaseCooldown) {
        chaser.targetRole = 'follow-attack';
        chaser.chaseCommitTimer = 10.0;
        chaser.attackReactionTargetId = attacker.id;
        chaser.followTargetId = attacker.id;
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
        chaser.targetRole = 'follow-attack';
        chaser.chaseCommitTimer = 10.0;
        chaser.attackReactionTargetId = attacker.id;
        chaser.followTargetId = attacker.id;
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

export interface PassAttackReactionEvent {
  attackerId: string;
  attackerName: string;
  reactorId: string;
  reactorName: string;
  reactionType: 'jump' | 'chase';
  isDangerous: boolean;
}

/**
 * Tracks 1-based position numbers within each PelotonGroup and triggers realistic intra-group
 * attack reactions ONLY when a primary attacker physically passes a rider by position number
 * (or for Position 2-3 right behind a Position-1 attacker). Prevents pack-wide chain reactions.
 */
export function evaluateGroupAttackPasses(
  allRiders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number,
  totalDistanceKm?: number
): PassAttackReactionEvent[] {
  const events: PassAttackReactionEvent[] = [];
  const activeRoute = getActiveRoute();
  const totalDistKm = totalDistanceKm ?? activeRoute?.totalDistanceKm ?? 48.5;
  const totalDistMeters = Math.max(1000, totalDistKm * 1000);

  // Decay per-attacker pass cooldowns and clear stale reaction markers
  for (const r of allRiders) {
    if (r.passedAttackCooldowns) {
      for (const key of Object.keys(r.passedAttackCooldowns)) {
        const nextVal = r.passedAttackCooldowns[key] - dtSeconds;
        if (nextVal <= 0) {
          delete r.passedAttackCooldowns[key];
        } else {
          r.passedAttackCooldowns[key] = nextVal;
        }
      }
    }
    if (
      r.targetRole !== 'attack' &&
      r.targetRole !== 'bridge' &&
      r.targetRole !== 'follow-attack' &&
      r.attackReactionDelay === undefined
    ) {
      r.attackReactionTargetId = undefined;
    }
    if (r.targetRole !== 'attack') {
      r.frontAttackProcessed = false;
    }
    if (r.hasFinished) {
      r.groupPosition = undefined;
      r.prevGroupId = undefined;
      r.prevGroupPosition = undefined;
    }
  }

  const lookup = getPelotonGroupLookup(allRiders, groups);

  for (let groupIdx = 0; groupIdx < groups.length; groupIdx++) {
    const group = groups[groupIdx];
    const groupRiders = lookup.groupRidersByIdx[groupIdx]
      .filter((r) => !r.hasFinished)
      .sort((a, b) => b.distance - a.distance || a.bib - b.bib);

    groupRiders.forEach((r, idx) => {
      r.groupPosition = idx + 1;
    });

    if (groupRiders.length < 2) {
      for (const r of groupRiders) {
        r.prevGroupId = group.id;
        r.prevGroupPosition = r.groupPosition;
      }
      continue;
    }

    const isTeamPeloton = lookup.isTeamPelotonByIdx[groupIdx];
    const controllingPacerIds = isTeamPeloton
      ? getDesignatedControllingPacerIdsForGroup(group, allRiders, groups)
      : new Set<string>();

    // Only PRIMARY attackers trigger pass evaluations; riders jumping in response, moving up inside the pack, chasing, or sprinting solely for a banner do NOT trigger breakaway chase chains.
    const primaryAttackers = groupRiders.filter(
      (a) =>
        a.targetRole === 'attack' &&
        !a.isMovingUp &&
        !a.attackReactionTargetId &&
        (!a.chaseStatus || a.chaseStatus === 'IDLE' || a.chaseStatus === 'PEELING_OFF') &&
        (a.chaseCommitTimer ?? 0) <= 0 &&
        !a.isBonked &&
        !isNonBreakawayBannerContestSprint(a)
    );

    for (const attacker of primaryAttackers) {
      const raceProgress = Math.max(0, Math.min(1, attacker.distance / totalDistMeters));
      const rolloutFloorM = Math.min(2500, totalDistMeters * 0.05);
      if (totalDistKm > 10 && attacker.distance < rolloutFloorM) {
        continue;
      }

      const attackerIsTop10 = isTopTenRatedInField(attacker, allRiders);
      const isDangerous = isDangerousAttacker(attacker, raceProgress, allRiders);
      const isTeamFirstQuarter =
        attacker.raceMode === 'team' && totalDistKm > 10 && raceProgress < 0.25;

      let existingJumpers = groupRiders.filter(
        (r) =>
          r.attackReactionTargetId === attacker.id &&
          (r.attackReactionDelay !== undefined || r.targetRole === 'attack')
      ).length;
      let existingChasers = groupRiders.filter(
        (r) =>
          r.attackReactionTargetId === attacker.id &&
          (r.targetRole === 'bridge' || r.targetRole === 'follow-attack')
      ).length;
      let tickBehindJumpers = 0;
      let tickBehindChasers = 0;
      let tickPassedJumpers = 0;
      let tickPassedChasers = 0;

      const isFrontStartAttack =
        attacker.prevGroupId === group.id &&
        attacker.prevGroupPosition === 1 &&
        attacker.groupPosition === 1 &&
        !attacker.frontAttackProcessed;

      for (const candidate of groupRiders) {
        if (candidate.id === attacker.id || isHumanControlledRider(candidate) || candidate.isBonked) continue;
        if (candidate.team && attacker.team && candidate.team === attacker.team) continue;
        if (candidate.passedAttackCooldowns?.[attacker.id]) continue;
        if (
          candidate.targetRole === 'attack' ||
          candidate.targetRole === 'bridge' ||
          candidate.targetRole === 'follow-attack' ||
          candidate.attackReactionDelay !== undefined
        ) {
          continue;
        }

        const passedInGroup =
          candidate.prevGroupId === group.id &&
          attacker.prevGroupId === group.id &&
          candidate.prevGroupPosition !== undefined &&
          attacker.prevGroupPosition !== undefined &&
          attacker.prevGroupPosition > candidate.prevGroupPosition &&
          (candidate.groupPosition ?? 999) > (attacker.groupPosition ?? 999);

        const immediateFrontWheelCheck =
          isFrontStartAttack &&
          (candidate.groupPosition ?? 999) >= 2 &&
          (candidate.groupPosition ?? 999) <= 3 &&
          attacker.distance - candidate.distance <= 6.0;

        const behindAttackerInGroup =
          (candidate.groupPosition ?? 999) > (attacker.groupPosition ?? 999) &&
          attacker.distance > candidate.distance;

        if (!passedInGroup && !immediateFrontWheelCheck && !behindAttackerInGroup) {
          continue;
        }

        const isBehindSightingOnly = behindAttackerInGroup && !passedInGroup && !immediateFrontWheelCheck;

        // Record pass evaluation cooldown so candidate evaluates once per attack surge
        candidate.passedAttackCooldowns = candidate.passedAttackCooldowns || {};
        candidate.passedAttackCooldowns[attacker.id] = 20.0;

        const attackerDistToGoMeters = Math.max(0, totalDistKm * 1000 - attacker.distance);
        const isLateRacePassWindow = isLateRaceLeaderDeferenceWindow(raceProgress, attackerDistToGoMeters);
        const isG2WheelMarker =
          isLateRacePassWindow &&
          isGroup2DomestiqueBehindGroup1Leader(candidate, allRiders, groups, groupIdx, lookup);
        const teammateInGroupAlreadyMarking = groupRiders.some(
          (m) =>
            m.id !== candidate.id &&
            m.team &&
            candidate.team &&
            m.team === candidate.team &&
            !m.hasFinished &&
            (m.attackReactionTargetId === attacker.id ||
              m.followTargetId === attacker.id ||
              m.targetRole === 'follow-attack')
        );

        // Team Race cohesion: skip if teammate already attacking/chasing/ahead (before final 20% unless leader stuck behind
        // or candidate is a late-race Group 2 domestique wheel-marking rival moves behind their Group 1 leader)
        if (candidate.raceMode === 'team' && candidate.team) {
          if (isG2WheelMarker) {
            if (teammateInGroupAlreadyMarking) {
              continue;
            }
          } else {
            const myLeader = allRiders.find((m) => m.team === candidate.team && m.teamRole === 'leader');
            const leaderGrpIdx = myLeader ? (lookup.groupIdxByRiderId.get(myLeader.id) ?? -1) : -1;
            const isLeaderBehind = Boolean(myLeader && leaderGrpIdx > 0 && !myLeader.hasFinished);
            const teammateBusyOrAhead = allRiders.some((m) => {
              if (m.id === candidate.id || m.team !== candidate.team || m.hasFinished) return false;
              if (m.targetRole === 'attack' || m.targetRole === 'bridge' || m.targetRole === 'follow-attack') return true;
              const mGrpIdx = lookup.groupIdxByRiderId.get(m.id) ?? -1;
              return groupIdx > 0 && mGrpIdx !== -1 && mGrpIdx < groupIdx;
            });
            if (teammateBusyOrAhead && raceProgress < 0.80 && !isLeaderBehind) {
              continue;
            }
          }
        }

        const isProtector =
          candidate.stageJob === 'protect-leader' ||
          candidate.stageJob === 'protect-secondary' ||
          candidate.stageJob === 'protect-third';
        if (isProtector && !isG2WheelMarker) continue;

        const wRatio =
          candidate.wPrimeMax && candidate.wPrimeMax > 0
            ? candidate.wPrimeBal / candidate.wPrimeMax
            : 1.0;

        // Late-race Group 2 wheel-marking (applies to both player and AI squads):
        // Domestiques sitting in Group 2+ behind their Group 1 leader mark rival counter-attacks
        // launching out of Group 2, then sit strictly on the rival's wheel without pulling.
        if (isG2WheelMarker) {
          const offChaseCooldown = !candidate.chaseCooldown || candidate.chaseCooldown <= 0;
          if (wRatio >= 0.45 && offChaseCooldown && !teammateInGroupAlreadyMarking) {
            candidate.attackReactionTargetId = attacker.id;
            candidate.followTargetId = attacker.id;
            candidate.attackReactionDelay = 0.6 + Math.random() * 0.9;
            candidate.statusEmoji = '⚡';
            candidate.statusEmojiTimer = 2.0;
            existingJumpers++;
            if (isBehindSightingOnly) tickBehindJumpers++;
            else tickPassedJumpers++;
            events.push({
              attackerId: attacker.id,
              attackerName: attacker.name,
              reactorId: candidate.id,
              reactorName: candidate.name,
              reactionType: 'jump',
              isDangerous,
            });
          }
          continue;
        }

        // FIRST 25% OF TEAM / STAGE RACE:
        // Only riders assigned stageJob === 'breakaway' react to non-top-10 attackers;
        // if attacker is rated top 10 of the field, contenders/markers/pacers react when passed.
        if (isTeamFirstQuarter) {
          if (!attackerIsTop10) {
            if (
              candidate.stageJob === 'breakaway' &&
              wRatio >= 0.55 &&
              (!candidate.attackCooldown || candidate.attackCooldown <= 0) &&
              (isBehindSightingOnly ? tickBehindJumpers < 2 && existingJumpers < 3 : tickPassedJumpers < 2 && existingJumpers < 4)
            ) {
              candidate.attackReactionTargetId = attacker.id;
              candidate.followTargetId = attacker.id;
              candidate.attackReactionDelay = 0.8 + Math.random() * 1.4;
              candidate.statusEmoji = '⚡';
              candidate.statusEmojiTimer = 2.0;
              existingJumpers++;
              if (isBehindSightingOnly) tickBehindJumpers++;
              else tickPassedJumpers++;
              events.push({
                attackerId: attacker.id,
                attackerName: attacker.name,
                reactorId: candidate.id,
                reactorName: candidate.name,
                reactionType: 'jump',
                isDangerous: false,
              });
            }
            continue;
          }
        }

        // Low-threat early domestiques (< 50%, >= 120s GC deficit) only attract breakaway joiners
        if (!isDangerous) {
          if (
            isLowThreatEarlyGcDomestique(attacker, raceProgress) &&
            candidate.stageJob === 'breakaway' &&
            wRatio >= 0.55 &&
            (!candidate.attackCooldown || candidate.attackCooldown <= 0) &&
            (isBehindSightingOnly ? tickBehindJumpers < 2 && existingJumpers < 2 : tickPassedJumpers < 2 && existingJumpers < 3)
          ) {
            candidate.attackReactionTargetId = attacker.id;
            candidate.followTargetId = attacker.id;
            candidate.attackReactionDelay = 1.0 + Math.random() * 1.5;
            candidate.statusEmoji = '⚡';
            candidate.statusEmojiTimer = 2.0;
            existingJumpers++;
            if (isBehindSightingOnly) tickBehindJumpers++;
            else tickPassedJumpers++;
            events.push({
              attackerId: attacker.id,
              attackerName: attacker.name,
              reactorId: candidate.id,
              reactorName: candidate.name,
              reactionType: 'jump',
              isDangerous: false,
            });
          }
          continue;
        }

        // Dangerous attack (top-10 in first 25%, or contender/leader/rival past 25%):
        const attackerRating = attacker.rating ?? 40.0;
        const isMarker = candidate.stageJob === 'mark-gc' || candidate.stageJob === 'mark-kom';
        const isProtectLeaderJob =
          candidate.stageJob === 'protect-gc' ||
          candidate.stageJob === 'protect-kom' ||
          candidate.stageJob === 'protect-sprint';
        const isLeader = isLeaderTeamRole(candidate.teamRole);

        const canAddJumper = isBehindSightingOnly
          ? tickBehindJumpers < 2 && existingJumpers < 2
          : tickPassedJumpers < 2 && existingJumpers < 4;

        let canJump = false;
        if (wRatio >= 0.60 && (!candidate.attackCooldown || candidate.attackCooldown <= 0) && canAddJumper) {
          if (isTeamPeloton) {
            if (isMarker || isProtectLeaderJob) {
              canJump =
                isMarkedRivalForJob(candidate, attacker) ||
                (isTeamFirstQuarter && attackerIsTop10) ||
                (candidate.stageJob === 'protect-gc' && raceProgress >= 0.85);
            } else if (isLeader) {
              if (candidate.stageJob === 'earn-sprint-points' && raceProgress < 0.70) {
                canJump = false;
              } else {
                canJump = Boolean(
                  candidate.isRival ||
                    (candidate.rating ?? 0) >= attackerRating - 3.5 ||
                    (isTeamFirstQuarter && attackerIsTop10)
                );
              }
            }
          } else {
            canJump = Boolean(candidate.isRival || (candidate.rating ?? 0) >= attackerRating - 3.5);
          }
        }

        if (canJump) {
          const ratingFactor = Math.min(0.35, Math.max(0, ((candidate.rating ?? 35) - 35) * 0.03));
          const jumpProb = 0.60 + ratingFactor;
          if (Math.random() < jumpProb) {
            candidate.attackReactionTargetId = attacker.id;
            candidate.followTargetId = attacker.id;
            candidate.attackReactionDelay = 0.8 + Math.random() * 1.7;
            candidate.statusEmoji = '⚡';
            candidate.statusEmojiTimer = 2.0;
            existingJumpers++;
            if (isBehindSightingOnly) tickBehindJumpers++;
            else tickPassedJumpers++;
            events.push({
              attackerId: attacker.id,
              attackerName: attacker.name,
              reactorId: candidate.id,
              reactorName: candidate.name,
              reactionType: 'jump',
              isDangerous: true,
            });
            continue;
          }
        }

        // Chase response for markers / natural chasers / controlling pacers when passed or seen from behind
        const offChaseCooldown = !candidate.chaseCooldown || candidate.chaseCooldown <= 0;
        const canAddChaser = isBehindSightingOnly
          ? tickBehindChasers < 2 && existingChasers < 2
          : tickPassedChasers < 3 && existingChasers < 5;
        if (wRatio >= 0.40 && offChaseCooldown && canAddChaser) {
          let shouldChase = false;
          if (isTeamPeloton) {
            if (!candidate.isUserTeam) {
              const isMarkerMatch =
                (isMarker || isProtectLeaderJob) &&
                (isMarkedRivalForJob(candidate, attacker) || (isTeamFirstQuarter && attackerIsTop10));
              const isPacer = controllingPacerIds.has(candidate.id);
              shouldChase = (isMarkerMatch && wRatio >= 0.45) || (isPacer && wRatio >= 0.35);
            }
          } else {
            const isNaturalChaser =
              candidate.teamRole === 'domestique' ||
              hasPhenotype(candidate, 'rouleur') ||
              hasPhenotype(candidate, 'time trialist') ||
              candidate.archetype === 'rouleur' ||
              Boolean(candidate.isRival);
            shouldChase = isNaturalChaser || Math.random() < 0.55;
          }

          if (shouldChase) {
            candidate.targetRole = 'follow-attack';
            candidate.chaseCommitTimer = 10.0;
            candidate.attackReactionTargetId = attacker.id;
            candidate.followTargetId = attacker.id;
            tryApplyDirectStatusEmoji(candidate, '🎯', 1.8, 20.0);
            existingChasers++;
            if (isBehindSightingOnly) tickBehindChasers++;
            else tickPassedChasers++;
            events.push({
              attackerId: attacker.id,
              attackerName: attacker.name,
              reactorId: candidate.id,
              reactorName: candidate.name,
              reactionType: 'chase',
              isDangerous: true,
            });
          }
        }
      }

      if (attacker.groupPosition === 1 && attacker.prevGroupPosition === 1) {
        attacker.frontAttackProcessed = true;
      }
    }

    for (const r of groupRiders) {
      r.prevGroupId = group.id;
      r.prevGroupPosition = r.groupPosition;
    }
  }

  return events;
}

export interface RaceFormationWattsInput {
  rider: Pick<
    RiderState,
    | 'raceMode'
    | 'chaingangPhase'
    | 'botErgRacePackMode'
    | 'raceFormationMode'
    | 'raceFormationBucket'
    | 'raceFormationPhase'
    | 'raceFormationSpeedDeltaMps'
    | 'raceFormationFollowRiderId'
    | 'sprintTrainStatus'
    | 'chaseStatus'
    | 'targetRole'
    | 'isPlayer'
    | 'manualOrderTimer'
    | 'controlMode'
    | 'isBonked'
    | 'sprintElapsedSeconds'
    | 'criticalPower'
    | 'maxSprintPower'
    | 'wPrimeBal'
    | 'wPrimeMax'
    | 'weightKg'
    | 'bikeWeightKg'
    | 'currentGradient'
    | 'currentCrr'
    | 'cdaBase'
    | 'draftBenefit'
    | 'speed'
  > &
    Partial<
      Pick<
        RiderState,
        | 'lane3dM'
        | 'pacelineWorkingLane3dM'
        | 'pacelineRotationState'
        | 'pacelinePhase'
        | 'playerRotateOffTimer'
        | 'rotatingTimer'
        | 'rotateOffStage'
      >
    >;
  baseWatts: number;
  baseRole: TacticalRole;
  groupBaseSpeedMps: number;
  groupCruiseSpeedMps?: number;
  isControlOrFullGasOverride?: boolean;
}

export interface RaceFormationWattsResult {
  applied: boolean;
  targetPower: number;
  role: TacticalRole;
  targetSpeedMps?: number;
  reason?: string;
}

export function computeRaceFormationTargetWatts(
  input: RaceFormationWattsInput
): RaceFormationWattsResult {
  const { rider, baseWatts, baseRole, groupBaseSpeedMps, isControlOrFullGasOverride = false } = input;

  // Strict override precedence: never fight training modes, team orders, trains, chases, attacks, bonk, or manual holds
  if (rider.raceMode === 'group-ride') {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'group-ride' };
  }
  if (rider.chaingangPhase !== undefined) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'training-chaingang' };
  }
  if (rider.botErgRacePackMode) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'bot-erg' };
  }
  if (rider.raceFormationMode !== 'RACE_PACELINE' && rider.raceFormationMode !== 'RACE_CHAINGANG') {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'inactive-mode' };
  }
  if (!rider.raceFormationBucket || rider.raceFormationBucket === 'detached') {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'detached' };
  }
  if (rider.isBonked) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'bonked' };
  }
  if (isControlOrFullGasOverride) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'control-or-full-gas' };
  }
  if ((rider.sprintElapsedSeconds ?? 0) > 0) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'sprinting' };
  }
  if (rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE') {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'sprint-train' };
  }
  if (rider.chaseStatus && rider.chaseStatus !== 'IDLE' && rider.chaseStatus !== 'SPENT') {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'chase-coalition' };
  }
  if (!rider.isPlayer && ((rider.manualOrderTimer ?? 0) > 0 || rider.controlMode === 'manual')) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'manual-hold' };
  }
  if (
    rider.targetRole === 'attack' ||
    rider.targetRole === 'bridge' ||
    rider.targetRole === 'follow-attack'
  ) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'active-target-role' };
  }
  if (
    baseRole === 'attack' ||
    baseRole === 'bridge' ||
    baseRole === 'follow-attack' ||
    baseRole === 'recover'
  ) {
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'active-base-role' };
  }

  const cp = Math.max(120, rider.criticalPower || 300);
  const wPrimeRatio =
    rider.wPrimeMax > 0 ? Math.max(0, Math.min(1, rider.wPrimeBal / rider.wPrimeMax)) : 1.0;
  const advancingCeilingRatio =
    wPrimeRatio >= 0.65 ? 1.24 : wPrimeRatio >= 0.35 ? 1.12 : wPrimeRatio >= 0.20 ? 1.02 : 0.90;
  const maxSprintCap =
    rider.maxSprintPower && rider.maxSprintPower > 0 ? rider.maxSprintPower : Infinity;
  const advancingMaxWatts = Math.min(maxSprintCap, Math.round(cp * advancingCeilingRatio));
  const softPedalFloorWatts = Math.max(50, Math.round(cp * 0.40));
  const safeBaseSpeed = Math.max(
    1.4,
    Number.isFinite(groupBaseSpeedMps) && groupBaseSpeedMps > 1.4
      ? groupBaseSpeedMps
      : rider.speed || 8.0
  );
  const totalMassKg = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
  const gradient = rider.currentGradient || 0;
  const cdaBase = rider.cdaBase || 0.31;
  const draftReduction = rider.draftBenefit || 0;
  const phase = rider.raceFormationPhase;

  // Tail-pocket riders sit smoothly behind the conveyor without surging into the rotation
  if (rider.raceFormationBucket === 'tail_pocket' || phase === 'tail_draft') {
    const tailCap = Math.round(cp * (baseRole === 'pull' ? 0.95 : 0.98));
    return {
      applied: true,
      targetPower: Math.max(0, Math.min(tailCap, Math.round(baseWatts))),
      role: 'draft',
      targetSpeedMps: safeBaseSpeed,
      reason: 'tail-draft',
    };
  }

  if (rider.raceFormationMode === 'RACE_PACELINE') {
    if (phase === 'pulling') {
      const groupCruiseSpeed =
        typeof input.groupCruiseSpeedMps === 'number' &&
        Number.isFinite(input.groupCruiseSpeedMps) &&
        input.groupCruiseSpeedMps > 1.4
          ? input.groupCruiseSpeedMps
          : safeBaseSpeed;
      const targetSpeedMps = Math.max(safeBaseSpeed, groupCruiseSpeed);
      const posture: AeroPosture = targetSpeedMps > 10.5 && gradient < 0.045 ? 'drops' : 'hoods';
      const reqPullWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: rider.speed || targetSpeedMps,
        targetSpeedMps,
        totalMassKg,
        gradient,
        cdaBase,
        draftReduction: Math.min(draftReduction, 0.06),
        posture,
        crr: rider.currentCrr,
        accelTimeConstantSec: 1.4,
      });
      const pullCeilingWatts = Math.min(advancingMaxWatts, Math.round(cp * 1.15));
      const floorPullWatts = Math.min(
        pullCeilingWatts,
        Math.max(softPedalFloorWatts, Math.round(reqPullWatts))
      );
      const targetPower = Math.min(
        pullCeilingWatts,
        Math.max(Math.round(baseWatts), floorPullWatts)
      );
      return {
        applied: true,
        targetPower,
        role: 'pull',
        targetSpeedMps,
        reason: 'paceline-pulling',
      };
    }
    if (phase === 'drafting') {
      const targetSpeedMps = safeBaseSpeed;
      const rawWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: rider.speed || safeBaseSpeed,
        targetSpeedMps,
        totalMassKg,
        gradient,
        cdaBase,
        draftReduction,
        posture: 'hoods',
        crr: rider.currentCrr,
        accelTimeConstantSec: 2.4,
      });
      const ceilingWatts = Math.min(advancingMaxWatts, Math.round(cp * 1.05));
      return {
        applied: true,
        targetPower: Math.min(ceilingWatts, Math.max(softPedalFloorWatts, Math.round(rawWatts))),
        role: 'draft',
        targetSpeedMps,
        reason: 'paceline-drafting',
      };
    }
    if (phase === 'swinging_off') {
      const workingLineM =
        typeof rider.pacelineWorkingLane3dM === 'number' &&
        Number.isFinite(rider.pacelineWorkingLane3dM)
          ? rider.pacelineWorkingLane3dM
          : 0;
      const rotState = getPacelineRotationState({
        pacelineRotationState: rider.pacelineRotationState,
        pacelinePhase: rider.pacelinePhase,
        playerRotateOffTimer: rider.playerRotateOffTimer,
        rotatingTimer: rider.rotatingTimer,
        rotateOffStage: rider.rotateOffStage,
        lane3dM: rider.lane3dM ?? 0,
        pacelineWorkingLane3dM: rider.pacelineWorkingLane3dM,
        raceFormationPhase: rider.raceFormationPhase,
      });
      const isLaterallyClear =
        Math.abs((rider.lane3dM ?? 0) - workingLineM) >= 0.85 ||
        rotState === 'DROPPING_BACK';
      const delta = isLaterallyClear
        ? Math.min(0, rider.raceFormationSpeedDeltaMps ?? -0.55)
        : 0;
      const targetSpeedMps = Math.max(1.4, safeBaseSpeed + delta);
      const rawWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: rider.speed || safeBaseSpeed,
        targetSpeedMps,
        totalMassKg,
        gradient,
        cdaBase,
        draftReduction,
        posture: 'hoods',
        crr: rider.currentCrr,
        accelTimeConstantSec: isLaterallyClear ? 2.6 : 1.5,
      });
      const ceilingWatts = isLaterallyClear
        ? Math.round(cp * 0.85)
        : Math.min(advancingMaxWatts, Math.round(cp * 1.05));
      return {
        applied: true,
        targetPower: Math.min(ceilingWatts, Math.max(softPedalFloorWatts, Math.round(rawWatts))),
        role: 'draft',
        targetSpeedMps,
        reason: 'paceline-swinging-off',
      };
    }
    return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'unhandled-phase' };
  }

  // RACE_CHAINGANG (working conveyor)
  if (phase === 'chaingang_advancing') {
    const delta = Math.max(0, rider.raceFormationSpeedDeltaMps ?? 0.40);
    const targetSpeedMps = Math.max(1.4, safeBaseSpeed + delta);
    const posture: AeroPosture = safeBaseSpeed > 10.5 && gradient < 0.045 ? 'drops' : 'hoods';
    const rawWatts = calculateRequiredPowerForSpeed({
      currentSpeedMps: rider.speed || safeBaseSpeed,
      targetSpeedMps,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction,
      posture,
      crr: rider.currentCrr,
      accelTimeConstantSec: 1.8,
    });
    return {
      applied: true,
      targetPower: Math.min(advancingMaxWatts, Math.max(softPedalFloorWatts, Math.round(rawWatts))),
      role: 'pull',
      targetSpeedMps,
      reason: 'chaingang-advancing',
    };
  }
  if (phase === 'chaingang_recovering') {
    const delta = Math.min(0, rider.raceFormationSpeedDeltaMps ?? -0.40);
    const targetSpeedMps = Math.max(1.4, safeBaseSpeed + delta);
    const rawWatts = calculateRequiredPowerForSpeed({
      currentSpeedMps: rider.speed || safeBaseSpeed,
      targetSpeedMps,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction,
      posture: 'hoods',
      crr: rider.currentCrr,
      accelTimeConstantSec: 2.6,
    });
    const ceilingWatts = Math.round(cp * 0.92);
    return {
      applied: true,
      targetPower: Math.min(ceilingWatts, Math.max(softPedalFloorWatts, Math.round(rawWatts))),
      role: 'draft',
      targetSpeedMps,
      reason: 'chaingang-recovering',
    };
  }
  if (phase === 'pulling') {
    return {
      applied: true,
      targetPower: Math.round(baseWatts),
      role: baseRole,
      targetSpeedMps: safeBaseSpeed,
      reason: 'chaingang-pulling',
    };
  }
  if (phase === 'drafting') {
    const targetSpeedMps = safeBaseSpeed;
    const rawWatts = calculateRequiredPowerForSpeed({
      currentSpeedMps: rider.speed || safeBaseSpeed,
      targetSpeedMps,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction,
      posture: 'hoods',
      crr: rider.currentCrr,
      accelTimeConstantSec: 2.4,
    });
    const ceilingWatts = Math.min(advancingMaxWatts, Math.round(cp * 1.05));
    return {
      applied: true,
      targetPower: Math.min(ceilingWatts, Math.max(softPedalFloorWatts, Math.round(rawWatts))),
      role: 'draft',
      targetSpeedMps,
      reason: 'chaingang-drafting',
    };
  }

  return { applied: false, targetPower: baseWatts, role: baseRole, reason: 'unhandled-phase' };
}

function computeRaceFormationGroupBaseSpeedMps(
  myGroup: PelotonGroup | undefined,
  allRiders: RiderState[],
  fallbackSpeed: number
): number {
  const rf = myGroup?.raceFormation;
  if (myGroup && rf) {
    const workingIdSet = new Set(rf.workingIds);
    const nonSwingingSpeeds: number[] = [];
    for (const r of allRiders) {
      if (
        workingIdSet.has(r.id) &&
        r.id !== rf.swingOffRiderId &&
        r.raceFormationPhase !== 'swinging_off' &&
        Number.isFinite(r.speed) &&
        r.speed > 1.5
      ) {
        nonSwingingSpeeds.push(r.speed);
      }
    }
    if (nonSwingingSpeeds.length > 0) {
      nonSwingingSpeeds.sort((a, b) => a - b);
      const startIdx = Math.floor(nonSwingingSpeeds.length / 2);
      let topSum = 0;
      for (let i = startIdx; i < nonSwingingSpeeds.length; i++) {
        topSum += nonSwingingSpeeds[i];
      }
      const topHalfPace = topSum / (nonSwingingSpeeds.length - startIdx);
      const cruiseFloor =
        typeof myGroup.raceFormationCruiseSpeedMps === 'number' &&
        Number.isFinite(myGroup.raceFormationCruiseSpeedMps) &&
        myGroup.raceFormationCruiseSpeedMps > 1.5
          ? Math.min(myGroup.raceFormationCruiseSpeedMps, topHalfPace + 0.35)
          : topHalfPace;
      return Math.max(topHalfPace, cruiseFloor);
    }
    if (rf.activePullerId) {
      const puller = allRiders.find((r) => r.id === rf.activePullerId);
      if (puller && Number.isFinite(puller.speed) && puller.speed > 1.5) {
        return puller.speed;
      }
    }
  }
  if (myGroup && Number.isFinite(myGroup.avgSpeed) && myGroup.avgSpeed > 1.5) {
    return myGroup.avgSpeed;
  }
  return Math.max(1.4, Number.isFinite(fallbackSpeed) ? fallbackSpeed : 8.0);
}

function applyCornerExitAccelerationDecision(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  lookup: PelotonGroupLookup,
  decision: {
    targetPower: number;
    posture: AeroPosture;
    role: TacticalRole;
    triggerEmoji?: string;
    speech?: string;
  },
  neutralPaceCar?: NeutralPaceCarState
): {
  targetPower: number;
  posture: AeroPosture;
  role: TacticalRole;
  triggerEmoji?: string;
  speech?: string;
} {
  const surgeRem = rider.cornerExitSurgeTimerSec ?? 0;
  if (surgeRem <= 0) return decision;
  if (rider.hasFinished || rider.isBonked) return decision;
  if (
    neutralPaceCar?.active ||
    rider.raceMode === 'group-ride' ||
    rider.chaingangPhase !== undefined ||
    rider.botErgRacePackMode
  ) {
    return decision;
  }
  if (rider.isCornerCoasting || (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05)) {
    return decision;
  }
  if (
    rider.pacelinePhase === 'rotating-off' ||
    decision.role === 'recover' ||
    rider.isPullOrderRecovering
  ) {
    return decision;
  }

  const wPrimeRatio =
    rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
  if (wPrimeRatio < 0.16) return decision;

  const cp = Math.max(150, rider.criticalPower || 300);
  const maxSprint = Math.max(cp * 1.6, rider.maxSprintPower || cp * 2.3);
  const speed = Math.max(0, rider.speed || 0);
  const targetSpeedMps = rider.cornerExitTargetSpeedMps ?? speed + 2.0;
  const deficitMps = Math.max(0, targetSpeedMps - speed);
  if (deficitMps <= 0.20) return decision;

  // Check whether the rider has clear air / front-edge track or is closely tucked behind a wheel ahead.
  const myGroupIdx = lookup.groupIdxByRiderId.get(rider.id);
  const pool =
    myGroupIdx !== undefined && lookup.groupRidersByIdx[myGroupIdx]
      ? lookup.groupRidersByIdx[myGroupIdx]
      : allRiders;
  const selfLane = typeof rider.lane3dM === 'number' ? rider.lane3dM : 0;
  let closestAhead: RiderState | null = null;
  let closestAheadGapM = Infinity;
  for (let i = 0; i < pool.length; i++) {
    const other = pool[i];
    if (other.id === rider.id || other.hasFinished || other.isBonked) continue;
    if (isRiderRotatingOff(other)) continue;
    const dLong = other.distance - rider.distance;
    if (dLong <= 0.4 || dLong > 4.2) continue;
    const otherLane = typeof other.lane3dM === 'number' ? other.lane3dM : 0;
    if (Math.abs(otherLane - selfLane) > 0.85) continue;
    const wheelGap = dLong - BIKE_LENGTH;
    if (wheelGap < closestAheadGapM) {
      closestAheadGapM = wheelGap;
      closestAhead = other;
    }
  }
  if (
    rider.wheelLockLeaderId &&
    typeof rider.wheelLockGapM === 'number' &&
    rider.wheelLockGapM < closestAheadGapM
  ) {
    const lockLeader = lookup.riderById.get(rider.wheelLockLeaderId);
    if (lockLeader && !lockLeader.hasFinished && !lockLeader.isBonked) {
      closestAhead = lockLeader;
      closestAheadGapM = rider.wheelLockGapM;
    }
  }

  const isFrontOrOpen =
    decision.role === 'pull' ||
    decision.role === 'attack' ||
    decision.role === 'bridge' ||
    decision.role === 'follow-attack' ||
    Boolean(rider.isMovingUp) ||
    (rider.groupPosition !== undefined && rider.groupPosition <= 3) ||
    !closestAhead ||
    closestAheadGapM >= 2.5 ||
    closestAhead.speed > speed + 0.35;

  const deficitFactor = Math.min(1.0, deficitMps / 3.6);
  const taperScale = Math.min(1.0, 0.84 + 0.16 * Math.min(1.0, surgeRem / 1.5));
  const wReserveScale = rider.isRecoveringWPrime
    ? 0.68
    : wPrimeRatio >= 0.38
    ? 1.0
    : Math.max(0.55, (wPrimeRatio - 0.16) / 0.22);
  const fatigueNorm = Math.max(0, Math.min(1, Number.isFinite(rider.fatigueIndex) ? rider.fatigueIndex : 0));
  const fatigueScale = 1.0 - 0.16 * fatigueNorm;
  const freshScale = taperScale * wReserveScale * fatigueScale;

  let surgeWatts: number;
  if (isFrontOrOpen) {
    // Lead & clear-lane riders kick decisively out of the apex (~1.15-1.50x CP) to snap back onto the gas.
    const posScale =
      rider.groupPosition !== undefined && rider.groupPosition > 3
        ? Math.min(1.08, 1.0 + (rider.groupPosition - 3) * 0.008)
        : 1.0;
    const baseRatio = (1.20 + 0.30 * deficitFactor) * posScale;
    const effRatio = Math.max(rider.isRecoveringWPrime ? 0.92 : 1.15, baseRatio * freshScale);
    const maxCap = rider.isRecoveringWPrime
      ? Math.round(cp * 1.12)
      : Math.round(Math.min(maxSprint * 0.84, cp * 1.52));
    surgeWatts = Math.min(maxCap, Math.round(cp * effRatio));
  } else {
    // Closely tucked drafting followers accelerate crisply with the wheel ahead without bumping into it.
    const leaderSpeed = Math.max(1.4, closestAhead!.speed);
    const desiredMatchSpeed = Math.min(
      targetSpeedMps,
      leaderSpeed + Math.max(0, (closestAheadGapM - 1.95) * 0.65)
    );
    const physMatchWatts = calculateRequiredPowerForSpeed({
      currentSpeedMps: Math.max(1.4, speed),
      targetSpeedMps: desiredMatchSpeed,
      totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
      gradient: rider.currentGradient || 0,
      cdaBase: rider.cdaBase || 0.30,
      draftReduction: rider.draftBenefit || 0,
      posture: 'drops',
      crr: rider.currentCrr,
      accelTimeConstantSec: 0.68,
      maxAccelMps2: 1.65,
    });
    const aheadAccelerating =
      (closestAhead!.lastAccelMps2 ?? 0) > 0.08 ||
      (closestAhead!.cornerExitSurgeTimerSec ?? 0) > 0 ||
      closestAheadGapM > 2.05;
    const leaderPullingAway = closestAhead!.speed > speed + 0.20;
    const hasOpenFollowRoom = closestAheadGapM >= 1.55 || leaderPullingAway;
    const gapBoost = Math.min(0.14, Math.max(0, (closestAheadGapM - 1.2) * 0.08));
    const followFloor =
      aheadAccelerating && hasOpenFollowRoom
        ? Math.round(cp * (1.15 + 0.24 * deficitFactor + gapBoost) * freshScale)
        : Math.round(cp * 0.72 * freshScale);
    const followCap = Math.round(
      Math.min(maxSprint * 0.78, cp * (rider.isRecoveringWPrime ? 1.08 : 1.50))
    );
    surgeWatts = Math.min(followCap, Math.max(followFloor, Math.round(physMatchWatts)));
  }

  if (surgeWatts <= decision.targetPower && decision.posture !== 'super-tuck') {
    return decision;
  }

  const finalWatts = Math.max(decision.targetPower, surgeWatts);
  const grad = Number.isFinite(rider.currentGradient) ? rider.currentGradient : 0;
  const shouldStandKick =
    finalWatts >= cp * 1.26 &&
    deficitMps >= 1.2 &&
    surgeRem >= 0.75 &&
    grad > -0.14 &&
    wPrimeRatio >= 0.24 &&
    (isFrontOrOpen || closestAheadGapM >= 2.20);

  let nextPosture: AeroPosture = decision.posture;
  if (decision.posture !== 'standing') {
    if (shouldStandKick) {
      nextPosture = 'standing';
    } else if (finalWatts >= cp * 0.95) {
      nextPosture = 'drops';
    } else if (decision.posture === 'super-tuck' && finalWatts > 25 && speed < 15.8) {
      nextPosture = 'drops';
    }
  }

  const nextRole: TacticalRole =
    decision.role === 'super-tuck' && finalWatts > 25
      ? isFrontOrOpen
        ? 'pull'
        : 'draft'
      : decision.role;

  return {
    ...decision,
    targetPower: finalWatts,
    posture: nextPosture,
    role: nextRole,
  };
}

export function updateAiRiderDecisions(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number,
  playerTeamOrder?: TeamOrder,
  upcomingBanners?: CourseBanner[],
  neutralPaceCar?: NeutralPaceCarState,
  aiDrainMultiplier = 1.0,
  hasExplicitPlayerTeamOrder?: boolean,
  sprintTrainState?: SprintTrainCoordinatorState,
  teamTacticsContext?: TeamTacticsContextState
): { targetPower: number; posture: AeroPosture; role: TacticalRole; triggerEmoji?: string; speech?: string } {
  const baseDecision = evaluateBaseAiRiderDecision(
    rider,
    allRiders,
    groups,
    dtSeconds,
    playerTeamOrder,
    upcomingBanners,
    neutralPaceCar,
    aiDrainMultiplier,
    hasExplicitPlayerTeamOrder,
    sprintTrainState,
    teamTacticsContext
  );

  const lookup = getPelotonGroupLookup(allRiders, groups);

  if (
    neutralPaceCar?.active ||
    rider.raceMode === 'group-ride' ||
    rider.chaingangPhase !== undefined ||
    rider.botErgRacePackMode ||
    (rider.raceFormationMode !== 'RACE_PACELINE' && rider.raceFormationMode !== 'RACE_CHAINGANG') ||
    rider.raceFormationBucket === 'detached'
  ) {
    return applyCornerExitAccelerationDecision(
      rider,
      allRiders,
      groups,
      lookup,
      baseDecision,
      neutralPaceCar
    );
  }

  const isControlOrFullGasOverride =
    Boolean(rider.isUserTeam) &&
    (playerTeamOrder === 'control' ||
      playerTeamOrder === 'break' ||
      (Boolean(hasExplicitPlayerTeamOrder) && playerTeamOrder === 'chase'));

  const rawGroupIdx = lookup.groupIdxByRiderId.get(rider.id);
  const myGroup = rawGroupIdx !== undefined ? groups[rawGroupIdx] : undefined;
  const groupBaseSpeedMps = computeRaceFormationGroupBaseSpeedMps(myGroup, allRiders, rider.speed);

  const modulated = computeRaceFormationTargetWatts({
    rider,
    baseWatts: baseDecision.targetPower,
    baseRole: baseDecision.role,
    groupBaseSpeedMps,
    groupCruiseSpeedMps: myGroup?.raceFormationCruiseSpeedMps,
    isControlOrFullGasOverride,
  });

  if (!modulated.applied) {
    return applyCornerExitAccelerationDecision(
      rider,
      allRiders,
      groups,
      lookup,
      baseDecision,
      neutralPaceCar
    );
  }

  let posture: AeroPosture = baseDecision.posture;
  const phase = rider.raceFormationPhase;
  if (posture !== 'super-tuck') {
    if (phase === 'chaingang_advancing') {
      posture =
        groupBaseSpeedMps > 10.5 && (rider.currentGradient || 0) < 0.045 ? 'drops' : 'hoods';
    } else if (
      phase === 'swinging_off' ||
      phase === 'chaingang_recovering' ||
      phase === 'tail_draft' ||
      phase === 'drafting'
    ) {
      posture = 'hoods';
    }
  }

  return applyCornerExitAccelerationDecision(
    rider,
    allRiders,
    groups,
    lookup,
    {
      ...baseDecision,
      targetPower: modulated.targetPower,
      role: modulated.role,
      posture,
    },
    neutralPaceCar
  );
}

function evaluateBaseAiRiderDecision(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  dtSeconds: number,
  playerTeamOrder?: TeamOrder,
  upcomingBanners?: CourseBanner[],
  neutralPaceCar?: NeutralPaceCarState,
  aiDrainMultiplier = 1.0,
  hasExplicitPlayerTeamOrder?: boolean,
  sprintTrainState?: SprintTrainCoordinatorState,
  teamTacticsContext?: TeamTacticsContextState
): { targetPower: number; posture: AeroPosture; role: TacticalRole; triggerEmoji?: string; speech?: string } {
  rider.isHoldingLeaderNose = false;
  if (!rider.isPlayer) {
    rider.isMovingUp = false;
  }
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
  if (rider.attackCommitTimer && rider.attackCommitTimer > 0) {
    rider.attackCommitTimer = Math.max(0, rider.attackCommitTimer - dtSeconds);
  }
  if (rider.harmonyBadgeCooldown && rider.harmonyBadgeCooldown > 0) {
    rider.harmonyBadgeCooldown = Math.max(0, rider.harmonyBadgeCooldown - dtSeconds);
  }

  const lookup = getPelotonGroupLookup(allRiders, groups);
  const rawGroupIdx = lookup.groupIdxByRiderId.get(rider.id);
  const myGroup = rawGroupIdx !== undefined ? groups[rawGroupIdx] : undefined;
  const myGroupIdx = rawGroupIdx ?? 0;
  const myGroupMemberSet = rawGroupIdx !== undefined ? lookup.groupMemberSetByIdx[rawGroupIdx] : undefined;

  // Neutralized Start Zone: pack rides calmly behind the Commissaire Pace Car before KM 0 (no attacks/breakaways)
  if (neutralPaceCar?.active) {
    rider.isRecoveringWPrime = false;
    rider.attackReactionDelay = undefined;
    rider.attackReactionTargetId = undefined;
    rider.chaseCommitTimer = 0;
    rider.attackCommitTimer = 0;
    rider.roleCooldown = 0;

    if (rider.isBonked) {
      return {
        targetPower: Math.round(rider.criticalPower * 0.60),
        posture: 'hoods',
        role: 'recover',
      };
    }

    const gapToCar = Math.max(0.5, neutralPaceCar.distance - rider.distance);
    const pos = Math.max(1, rider.groupPosition ?? 1);
    const row = Math.floor((pos - 1) / 3);
    const targetGapFromCar = gapToCar > 14.0 ? 8.0 : 3.8 + Math.min(8.0, row * 2.1);

    const follow = calculateDraftFollowWattage({
      followerSpeedMps: rider.speed,
      leaderSpeedMps: neutralPaceCar.speed,
      leaderAvgSpeedMps: neutralPaceCar.speed,
      gapMeters: gapToCar,
      targetGapMeters: targetGapFromCar,
      totalMassKg: rider.weightKg + rider.bikeWeightKg,
      gradient: rider.currentGradient || 0,
      cdaBase: rider.cdaBase,
      draftReduction: rider.draftBenefit,
      posture: 'hoods',
      criticalPower: rider.criticalPower,
      wPrimeBal: rider.wPrimeBal,
      isBonked: rider.isBonked,
    });

    const maxNeutralWatts = Math.round(
      rider.criticalPower * (rider.currentGradient > 0.04 ? 1.05 : 0.96)
    );
    const minNeutralWatts =
      rider.currentGradient < -0.02 ? 0 : Math.round(rider.criticalPower * 0.35);
    const targetPower = Math.max(minNeutralWatts, Math.min(maxNeutralWatts, follow.targetWatts));
    const posture: AeroPosture =
      rider.currentGradient < -0.04 && rider.speed > 13.5 ? 'super-tuck' : 'hoods';

    return {
      targetPower,
      posture,
      role: 'draft',
    };
  }

  // Team Group Ride (Non-Competitive Training):
  // Single continuous rotating paceline obeying Team Orders 1 (Warmup/Cooldown speed-match), 2 (Z2 75%), 3 (Tempo 90%), 4 (Thresh 100%), 5 (TTT 115%).
  // Zero attacks, zero breakaways, zero banner sprints, zero rival chasing.
  if (rider.raceMode === 'group-ride') {
    rider.isRecoveringWPrime = false;
    rider.attackReactionDelay = undefined;
    rider.attackReactionTargetId = undefined;
    rider.chaseCommitTimer = 0;
    rider.attackCommitTimer = 0;
    rider.roleCooldown = 0;
    rider.followTargetId = null;

    if (rider.isBonked && !(rider.botErgRacePackMode && !rider.isPlayer)) {
      return {
        targetPower: Math.round(rider.criticalPower * 0.60),
        posture: 'hoods',
        role: 'recover',
      };
    }

    // Free-flowing Race Pack Bot ERG Mode (Career Z2 Base rides):
    // Disables locked paceline/Chaingang lanes, escort locks, attacks, breakaways, chases, and sprint/mountain trains.
    // Assigns 2 Front Road Captains (0.0..1.5m) + staggered Mid/Tail teammates (~2.2..5.5m) with gentle ~45s rotation.
    if (rider.botErgRacePackMode) {
      rider.chaingangPhase = undefined;
      rider.pacelinePhase = undefined;
      rider.pacelineLaneTargetM = undefined;
      rider.pacelineRotationState = undefined;
      rider.escortLaneTargetM = undefined;
      rider.sprintTrainStatus = 'IDLE';

      const aiPeers = allRiders
        .filter((o) => !o.isPlayer && !o.hasFinished)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const peerCount = aiPeers.length;
      const myPeerIdx = Math.max(
        0,
        aiPeers.findIndex((o) => o.id === rider.id)
      );

      const safeDt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
      const clockSec = (rider.botErgClockSec ?? 0) + safeDt;
      rider.botErgClockSec = clockSec;

      const BOT_ERG_ROTATION_PERIOD_SEC = 45;
      const rotationEpoch = Math.floor(clockSec / BOT_ERG_ROTATION_PERIOD_SEC);
      const roleRank = peerCount > 0 ? (myPeerIdx + rotationEpoch) % peerCount : 0;
      const captainCount = Math.min(2, Math.max(1, peerCount));
      const isFrontCaptain = roleRank < captainCount;

      let aiFrontDist = rider.distance;
      let captainSpeedSum = 0;
      let captainSpeedCount = 0;
      let frontClusterSpeedSum = 0;
      let frontClusterCount = 0;
      for (let i = 0; i < peerCount; i++) {
        const peer = aiPeers[i];
        if (peer.distance > aiFrontDist) {
          aiFrontDist = peer.distance;
        }
        const peerRoleRank = (i + rotationEpoch) % peerCount;
        if (peerRoleRank < captainCount) {
          captainSpeedSum += peer.speed;
          captainSpeedCount++;
        }
      }
      for (let i = 0; i < peerCount; i++) {
        const peer = aiPeers[i];
        if (peer.distance >= aiFrontDist - 2.0) {
          frontClusterSpeedSum += peer.speed;
          frontClusterCount++;
        }
      }

      // Include player in packFrontDist only when riding right on the nose so bots never chase an off-front break
      let packFrontDist = aiFrontDist;
      for (let i = 0; i < allRiders.length; i++) {
        const o = allRiders[i];
        if (o.isPlayer && !o.hasFinished && o.distance > packFrontDist && o.distance <= aiFrontDist + 3.5) {
          packFrontDist = o.distance;
        }
      }

      const frontRefSpeed =
        frontClusterCount > 0
          ? frontClusterSpeedSum / frontClusterCount
          : captainSpeedCount > 0
          ? captainSpeedSum / captainSpeedCount
          : rider.speed;

      const breathPhase = myPeerIdx * 1.37;
      let rawDesiredDepthM: number;
      if (isFrontCaptain) {
        rawDesiredDepthM =
          roleRank === 0
            ? Math.max(0.0, Math.min(1.45, 0.20 + Math.sin(clockSec * 0.28 + breathPhase) * 0.15))
            : Math.max(0.0, Math.min(1.45, 0.85 + Math.sin(clockSec * 0.25 + breathPhase + 1.1) * 0.22));
      } else {
        const tailIdx = roleRank - captainCount;
        const tailCount = Math.max(1, peerCount - captainCount);
        const tailFrac = tailCount > 1 ? tailIdx / (tailCount - 1) : 0.35;
        rawDesiredDepthM = Math.max(
          2.2,
          Math.min(5.5, 2.50 + tailFrac * 2.50 + Math.sin(clockSec * 0.23 + breathPhase) * 0.20)
        );
      }

      // Smooth target depth drift during ~45s road-captain rotations (never teleporting/snapping)
      const prevTargetDepthM = rider.botErgTargetDepthM;
      const maxDepthSlew = 0.40 * Math.max(0.05, safeDt);
      const targetDepthM =
        typeof prevTargetDepthM === 'number' && Number.isFinite(prevTargetDepthM)
          ? prevTargetDepthM +
            Math.max(-maxDepthSlew, Math.min(maxDepthSlew, rawDesiredDepthM - prevTargetDepthM))
          : rawDesiredDepthM;
      rider.botErgTargetDepthM = targetDepthM;

      const cruisePctCp =
        typeof rider.botErgTargetPctCp === 'number' &&
        Number.isFinite(rider.botErgTargetPctCp)
          ? Math.max(0.28, Math.min(1.65, rider.botErgTargetPctCp))
          : 0.65;
      const cruiseWatts = Math.max(70, Math.round(rider.criticalPower * cruisePctCp));
      const actualDepthM = Math.max(0, packFrontDist - rider.distance);
      const depthErrorM = actualDepthM - targetDepthM;

      const packPosture: AeroPosture =
        rider.currentGradient < -0.045 && rider.speed > 15.0
          ? 'super-tuck'
          : isFrontCaptain && actualDepthM <= 1.8 && rider.speed > 12.2
          ? 'drops'
          : 'hoods';

      if (isFrontCaptain) {
        if (depthErrorM > 1.2) {
          // Newly rotated-up captain gliding smoothly through the pack to the front pair
          const nominalGapM = BIKE_LENGTH + 1.4;
          const rollUpEval = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed,
            leaderSpeedMps: frontRefSpeed,
            leaderAvgSpeedMps: frontRefSpeed,
            groupAvgSpeedMps: frontRefSpeed,
            isPackDraftMode: false,
            gapMeters: Math.max(BIKE_LENGTH + 0.40, nominalGapM + depthErrorM),
            targetGapMeters: nominalGapM,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 7.5),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.30,
            draftReduction: 0,
            posture: packPosture,
            criticalPower: rider.criticalPower,
            wPrimeBal: rider.wPrimeBal,
            isBonked: false,
          });
          const minRollUpWatts = Math.round(cruiseWatts * 0.85);
          const maxRollUpWatts = Math.round(cruiseWatts * 1.18);
          return {
            targetPower: Math.max(minRollUpWatts, Math.min(maxRollUpWatts, rollUpEval.targetWatts)),
            posture: packPosture,
            role: 'pull',
          };
        }

        // Active front road captain holding modulated cruisePctCp with subtle front-pair cohesion trim
        let cohesionTrim = Math.max(-0.07, Math.min(0.08, depthErrorM * 0.045));
        if (actualDepthM <= 0.1 && captainCount >= 2) {
          let partnerGap = 0;
          for (let i = 0; i < peerCount; i++) {
            const peer = aiPeers[i];
            if (peer.id === rider.id) continue;
            const peerRoleRank = (i + rotationEpoch) % peerCount;
            if (peerRoleRank < captainCount) {
              partnerGap = Math.max(0, rider.distance - peer.distance);
              break;
            }
          }
          if (partnerGap > 1.6 && partnerGap < 5.0) {
            cohesionTrim = Math.min(cohesionTrim, -Math.min(0.08, (partnerGap - 1.6) * 0.03));
          }
        }
        return {
          targetPower: Math.max(70, Math.round(cruiseWatts * (1 + cohesionTrim))),
          posture: packPosture,
          role: 'pull',
        };
      }

      // Mid / Tail teammates draft smoothly at their staggered longitudinal depth (~2.2m..5.5m behind front)
      const nominalGapM = BIKE_LENGTH + 1.4;
      const draftEval = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed,
        leaderSpeedMps: frontRefSpeed,
        leaderAvgSpeedMps: frontRefSpeed,
        groupAvgSpeedMps: frontRefSpeed,
        isPackDraftMode: false,
        gapMeters: Math.max(BIKE_LENGTH + 0.40, nominalGapM + depthErrorM),
        targetGapMeters: nominalGapM,
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 7.5),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.30,
        draftReduction: 0,
        posture: packPosture,
        criticalPower: rider.criticalPower,
        wPrimeBal: rider.wPrimeBal,
        isBonked: false,
      });
      const minTrailWatts =
        (rider.currentGradient || 0) < -0.015 ? 0 : Math.round(cruiseWatts * 0.25);
      const maxTrailWatts =
        depthErrorM < -0.35
          ? Math.round(cruiseWatts * 0.88)
          : Math.round(cruiseWatts * 1.15);
      return {
        targetPower: Math.max(minTrailWatts, Math.min(maxTrailWatts, draftEval.targetWatts)),
        posture: packPosture,
        role: 'draft',
      };
    }

    // Chaingang Mode ("through-and-off" double paceline) AI controller
    if (rider.chaingangPhase !== undefined) {
      const cgState =
        myGroup?.chaingangState ||
        groups.find((g) => g.chaingangState)?.chaingangState;
      const isPacelineStyle = cgState?.style === 'paceline';
      const pacelineOrder = cgState?.pacelineOrder ?? playerTeamOrder;
      const pacelineOrderMeta = isPacelineStyle ? getGroupRideOrderMeta(pacelineOrder) : null;
      const intensity = cgState?.intensity ?? 'endurance';
      const meta = getChaingangIntensityMeta(intensity);
      const cruiseSpeedMps =
        cgState?.cruiseSpeedMps ?? rider.chaingangCruiseSpeedMps ?? 11.2;
      const halfWheelHold = Boolean(
        cgState &&
          cgState.halfWheelActive &&
          cgState.halfWheelTimerSec <= CHAINGANG_HALF_WHEEL_HOLD_SEC
      );
      const phase = rider.chaingangPhase;
      const totalMassKg = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
      const gradient = rider.currentGradient || 0;
      const cdaBase = rider.cdaBase || 0.31;
      const draftBenefit = rider.draftBenefit || 0;

      // Commanded [5] Regroup: Single-file lineup in current road order with whoever is out front riding 60% CP.
      if (phase === 'REGROUP' || cgState?.mode === 'regroup') {
        const regroupOrderIds =
          cgState?.regroupOrderIds && cgState.regroupOrderIds.length > 0
            ? cgState.regroupOrderIds
            : computeChaingangRegroupOrderIds(allRiders);
        const riderById = new Map(allRiders.map((r) => [r.id, r]));
        const slotIdx = regroupOrderIds.indexOf(rider.id);
        const effSlot = slotIdx >= 0 ? slotIdx : rider.chaingangSlot ?? 0;
        const targetGapM = BIKE_LENGTH + CHAINGANG_ADVANCING_GAP_M;
        const regroupPosture: AeroPosture =
          gradient < -0.045 && rider.speed > 15.0 ? 'super-tuck' : 'hoods';

        // Slot #0 (Whoever is currently out front): Lead single file at steady 60% CP
        if (effSlot === 0) {
          const regroupLeaderWatts = Math.min(
            rider.maxSprintPower || Infinity,
            Math.round(rider.criticalPower * CHAINGANG_REGROUP_LEADER_CP_RATIO)
          );
          return {
            targetPower: Math.max(80, regroupLeaderWatts),
            posture: regroupPosture,
            role: 'pull',
          };
        }

        // Slot #1..#N: Draft directly behind the rider ahead in current road order
        const targetAheadRider =
          effSlot > 0 ? riderById.get(regroupOrderIds[effSlot - 1]) : undefined;
        const playerRider = allRiders.find((r) => r.isPlayer && !r.hasFinished);
        const isPlayerHuman = Boolean(playerRider && isHumanControlledRider(playerRider));
        const playerSlotIdx = playerRider ? regroupOrderIds.indexOf(playerRider.id) : -1;
        const isBehindHumanPlayer = Boolean(
          isPlayerHuman && playerRider && playerSlotIdx >= 0 && effSlot > playerSlotIdx
        );

        let effectiveIdealDist = targetAheadRider
          ? targetAheadRider.distance - targetGapM
          : rider.distance;
        let referenceSpeed = targetAheadRider?.speed ?? cruiseSpeedMps;

        if (isBehindHumanPlayer && playerRider) {
          const slotsBehindPlayer = effSlot - playerSlotIdx;
          const playerBoundDist = playerRider.distance - slotsBehindPlayer * targetGapM;
          if (playerBoundDist < effectiveIdealDist) {
            effectiveIdealDist = playerBoundDist;
            referenceSpeed = playerRider.speed;
          }
        }

        const overshootM = rider.distance - effectiveIdealDist;
        if (overshootM > 0.55) {
          // Currently ahead of assigned slot (or ahead of human player we must sit behind): ease cleanly
          const safeRefSpeed = Math.max(5.0, referenceSpeed);
          const yieldDropMps = Math.min(3.0, 0.75 + overshootM * 0.30);
          const yieldTargetSpeed = Math.max(4.5, safeRefSpeed - yieldDropMps);
          if (overshootM > 0.95 && rider.speed > yieldTargetSpeed + 0.2) {
            return {
              targetPower: 0,
              posture: 'hoods',
              role: 'recover',
            };
          }
          const yieldWatts = calculateRequiredPowerForSpeed({
            currentSpeedMps: rider.speed,
            targetSpeedMps: yieldTargetSpeed,
            totalMassKg,
            gradient,
            cdaBase,
            draftReduction: draftBenefit,
            posture: 'hoods',
            crr: rider.currentCrr,
            accelTimeConstantSec: 2.4,
          });
          const yieldCap = Math.round(rider.criticalPower * 0.25);
          return {
            targetPower: Math.max(0, Math.min(yieldCap, Math.round(yieldWatts))),
            posture: 'hoods',
            role: 'recover',
          };
        }

        const virtualGapM = Math.max(0.4, effectiveIdealDist + targetGapM - rider.distance);
        const closingMps = rider.speed - referenceSpeed;
        const gapErrorM = virtualGapM - targetGapM;
        const refSpeedMps = Math.max(2.5, referenceSpeed);

        if (virtualGapM < BIKE_LENGTH + 0.02 && closingMps > 0.35) {
          return {
            targetPower: 0,
            posture: 'hoods',
            role: 'draft',
          };
        }

        // Smooth critically-damped PD headway controller keeps riders calmly on the exact 0.60m tire gap
        // so single-file Regroup settles cleanly on the centerline (0.0m) without surging, 0W cliffs, or clipping.
        const pTerm =
          gapErrorM >= 0
            ? gapErrorM * 0.55
            : gapErrorM < -0.10
            ? (gapErrorM + 0.10) * 1.15
            : 0;
        const dTerm = -closingMps * 0.48;
        const gapCorr = Math.max(-1.05, Math.min(1.05, pTerm + dTerm));
        const followTargetSpeedMps = Math.max(2.5, refSpeedMps + gapCorr);

        const reqFollowWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed,
          targetSpeedMps: followTargetSpeedMps,
          totalMassKg,
          gradient,
          cdaBase,
          draftReduction: draftBenefit,
          posture: virtualGapM > targetGapM + 2.5 && gradient <= 0.04 ? 'drops' : regroupPosture,
          crr: rider.currentCrr,
          accelTimeConstantSec: 2.5,
        });
        const maxCatchCap = Math.min(
          rider.maxSprintPower || Infinity,
          Math.round(
            rider.criticalPower *
              (virtualGapM > targetGapM + 3.0 ? 1.15 : virtualGapM > targetGapM + 1.0 ? 1.02 : 0.92)
          )
        );
        return {
          targetPower: Math.max(0, Math.min(maxCatchCap, Math.round(reqFollowWatts))),
          posture: virtualGapM > targetGapM + 2.5 && gradient <= 0.04 ? 'drops' : regroupPosture,
          role: 'draft',
        };
      }

      // Gentle regroup if separated >20s
      if (rider.groupRideRegroupActive) {
        const activePeers = allRiders.filter((r) => !r.hasFinished);
        const leadDist = activePeers.reduce(
          (m, r) => (r.distance > m ? r.distance : m),
          rider.distance
        );
        if (myGroupIdx === 0 || leadDist - rider.distance <= 3.0) {
          const z1WaitWatts = Math.round(
            rider.criticalPower * CHAINGANG_REGROUP_WAIT_CP_RATIO
          );
          return {
            targetPower: z1WaitWatts,
            posture: 'hoods',
            role: 'recover',
          };
        }
        const z4ChaseWatts = Math.round(
          rider.criticalPower * CHAINGANG_REGROUP_CHASE_CP_RATIO
        );
        return {
          targetPower: z4ChaseWatts,
          posture: gradient > 0.04 ? 'hoods' : 'drops',
          role: 'bridge',
        };
      }

      const fastTargetSpeed = cruiseSpeedMps + CHAINGANG_SPEED_DELTA_MPS;
      const slowTargetSpeed = Math.max(
        2.5,
        cruiseSpeedMps - CHAINGANG_SPEED_DELTA_MPS
      );

      let targetSpeedMps = fastTargetSpeed;
      let posture: AeroPosture =
        gradient < -0.045 && rider.speed > 15.0
          ? 'super-tuck'
          : gradient > 0.04
          ? 'hoods'
          : 'drops';
      let role: TacticalRole = 'draft';

      if (phase === 'CROSSING_TOP' || phase === 'RECOVERING') {
        // Anchor recovery lane to the average advancing-line speed minus 3 km/h so rotations
        // keep flowing smoothly over hills without chasing noisy single-rider ripples at the nose.
        let advSpeedSum = 0;
        let advCount = 0;
        for (let i = 0; i < allRiders.length; i++) {
          const o = allRiders[i];
          if (!o.hasFinished && o.chaingangPhase === 'ADVANCING') {
            advSpeedSum += o.speed;
            advCount++;
          }
        }
        targetSpeedMps =
          advCount > 0
            ? Math.max(2.5, advSpeedSum / advCount - 2 * CHAINGANG_SPEED_DELTA_MPS)
            : slowTargetSpeed;
        posture =
          gradient < -0.045 && rider.speed > 15.0 ? 'super-tuck' : 'hoods';
        role = 'recover';

        // Avoid overtaking slower recovering wheel directly ahead in the slow lane
        if (phase === 'RECOVERING') {
          const recAhead = allRiders
            .filter(
              (o) =>
                !o.hasFinished &&
                o.id !== rider.id &&
                o.chaingangPhase === 'RECOVERING' &&
                o.distance > rider.distance
            )
            .sort((a, b) => a.distance - b.distance)[0];
          if (
            recAhead &&
            recAhead.distance - rider.distance < BIKE_LENGTH + 1.2
          ) {
            const recGapErr = recAhead.distance - rider.distance - (BIKE_LENGTH + 1.0);
            const recTarget = recAhead.speed + Math.max(-0.45, Math.min(0.15, recGapErr * 0.45));
            targetSpeedMps = Math.min(targetSpeedMps, Math.max(2.5, recTarget));
          }
        }
        // Smooth deceleration/acceleration over gradient changes in the slow lane
        targetSpeedMps = Math.max(
          2.5,
          rider.speed + Math.max(-0.55, Math.min(0.40, targetSpeedMps - rider.speed))
        );
      } else if (phase === 'CROSSING_BOTTOM') {
        // Smooth continuous tail speed-match across -1.5m -> +2.35m (no piecewise jumps).
        const advPeers = allRiders
          .filter(
            (o) =>
              !o.hasFinished &&
              o.id !== rider.id &&
              o.chaingangPhase === 'ADVANCING'
          )
          .sort((a, b) => a.distance - b.distance);
        const advTail = advPeers[0];
        if (advTail && !halfWheelHold) {
          const targetGapM = BIKE_LENGTH + CHAINGANG_ADVANCING_GAP_M; // 2.35m
          const distBehindTail = advTail.distance - rider.distance;
          const tailRefSpeed = Math.max(2.5, advTail.speed);

          // Stay strictly slower than advTail until rear wheel clears (+1.75m), then glide smoothly into PD wheel lock
          const relSpeedMps = rider.speed - advTail.speed;
          const gapErrorM = distBehindTail - targetGapM;
          const pTerm =
            gapErrorM >= 0
              ? gapErrorM * 0.72
              : gapErrorM < -0.05
              ? (gapErrorM + 0.05) * 1.45
              : 0;
          const pdCorr = Math.max(-0.95, Math.min(1.05, pTerm - relSpeedMps * 0.55));
          if (distBehindTail < BIKE_LENGTH) {
            const passT = Math.max(0, Math.min(1, (distBehindTail + 1.5) / (BIKE_LENGTH + 1.5)));
            const smoothT = passT * passT * (3 - 2 * passT);
            targetSpeedMps = Math.max(2.5, tailRefSpeed + (-0.58 + smoothT * 0.46));
          } else {
            const mergeT = Math.max(0, Math.min(1, (distBehindTail - BIKE_LENGTH) / CHAINGANG_ADVANCING_GAP_M));
            const smoothMerge = mergeT * mergeT * (3 - 2 * mergeT);
            const mergeOffset = -0.12 * (1 - smoothMerge) + pdCorr * smoothMerge;
            targetSpeedMps = Math.max(2.5, tailRefSpeed + mergeOffset);
          }
        } else {
          targetSpeedMps = fastTargetSpeed;
        }
        role = 'draft';
      } else {
        // ADVANCING (Right-hand fast conveyor lane)
        const slot = rider.chaingangSlot ?? 0;
        role = slot === 0 ? 'pull' : 'draft';
        if (slot === 0) {
          if (isPacelineStyle) {
            const pullPosture: AeroPosture =
              gradient < -0.045 && rider.speed > 15.0
                ? 'super-tuck'
                : gradient > 0.04
                ? 'hoods'
                : pacelineOrder === 'warmup' || pacelineOrder === 'work'
                ? 'hoods'
                : 'drops';
            if (
              typeof cgState?.targetPctCpOverride === 'number' &&
              Number.isFinite(cgState.targetPctCpOverride)
            ) {
              const botWatts = Math.round(rider.criticalPower * cgState.targetPctCpOverride);
              const cap = rider.maxSprintPower > 0 ? rider.maxSprintPower : botWatts;
              return {
                targetPower: Math.max(80, Math.min(cap, botWatts)),
                posture: pullPosture,
                role: 'pull',
              };
            }
            const playerRider = allRiders.find((r) => r.isPlayer && !r.hasFinished);
            if (
              pacelineOrderMeta?.matchPlayerSpeed &&
              !rider.isPlayer &&
              playerRider &&
              isHumanControlledRider(playerRider)
            ) {
              const warmupWatts = computeGroupRideWarmupMatchWatts({
                rider,
                player: playerRider,
                groupSize: Math.max(1, allRiders.filter((r) => !r.hasFinished).length),
                posture: pullPosture,
              });
              return {
                targetPower: warmupWatts,
                posture: pullPosture,
                role: 'pull',
              };
            }
            const exactPullWatts = computeGroupRidePullWatts(rider, pacelineOrder);
            return {
              targetPower: exactPullWatts,
              posture: pullPosture,
              role: 'pull',
            };
          }
          // Front puller adjusts smoothly toward fastTargetSpeed without abrupt roller surges/drops
          const speedDelta = Math.max(-0.40, Math.min(0.45, fastTargetSpeed - rider.speed));
          targetSpeedMps = Math.max(2.5, rider.speed + speedDelta);
        } else if (!halfWheelHold) {
          const advAhead = allRiders
            .filter(
              (o) =>
                !o.hasFinished &&
                o.id !== rider.id &&
                o.chaingangPhase === 'ADVANCING' &&
                o.distance > rider.distance
            )
            .sort((a, b) => a.distance - b.distance)[0];
          if (advAhead) {
            const targetGapM = BIKE_LENGTH + CHAINGANG_ADVANCING_GAP_M; // 2.35m (0.60m tire gap)
            const gapM = advAhead.distance - rider.distance;
            const gapErrorM = gapM - targetGapM;
            const relSpeedMps = rider.speed - advAhead.speed;

            // Only hard-freewheel if genuinely closing onto the rear tire; otherwise feather watts via PD.
            if (gapM < BIKE_LENGTH + 0.12 && relSpeedMps > 0.22) {
              return {
                targetPower: 0,
                posture: 'hoods',
                role: 'draft',
              };
            }

            // Critically damped PD headway controller with no accel-feedforward ripple amplification
            // so riders track ~0.45-0.75m spacing smoothly over rolling hills with minimal oscillation.
            const refSpeedMps = Math.max(2.5, advAhead.speed);
            const pTerm =
              gapErrorM >= 0
                ? gapErrorM * 0.78
                : gapErrorM < -0.08
                ? (gapErrorM + 0.08) * 1.35
                : 0;
            const dTerm = -relSpeedMps * 0.58;
            const gapCorr = Math.max(-1.05, Math.min(1.05, pTerm + dTerm));
            targetSpeedMps = Math.max(2.5, refSpeedMps + gapCorr);
          }
        }
      }

      const accelTimeConstantSec =
        phase === 'CROSSING_BOTTOM'
          ? 1.25
          : phase === 'ADVANCING' && (rider.chaingangSlot ?? 0) > 0
          ? 1.30
          : phase === 'ADVANCING'
          ? 1.9
          : 2.0;

      const reqWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: rider.speed,
        targetSpeedMps,
        totalMassKg,
        gradient,
        cdaBase,
        draftReduction: draftBenefit,
        posture,
        crr: rider.currentCrr,
        accelTimeConstantSec,
      });
      const baseEffortRatio =
        isPacelineStyle && pacelineOrderMeta
          ? pacelineOrderMeta.pullMultiplier
          : meta.frontCpRatio;
      const effortCapRatio =
        phase === 'RECOVERING' || phase === 'CROSSING_TOP'
          ? isPacelineStyle
            ? Math.max(0.65, Math.min(0.90, baseEffortRatio - 0.12))
            : Math.max(0.85, meta.recoverCpRatio + 0.15)
          : phase === 'ADVANCING' && (rider.chaingangSlot ?? 0) === 0
          ? Math.max(1.05, baseEffortRatio + 0.15)
          : Math.max(1.12, baseEffortRatio + 0.16);
      const maxWatts = Math.min(
        rider.maxSprintPower || Infinity,
        Math.round(rider.criticalPower * effortCapRatio)
      );
      let finalTargetWatts = Math.max(0, Math.min(maxWatts, Math.round(reqWatts)));
      if (isPacelineStyle && pacelineOrderMeta?.matchPlayerSpeed && !rider.isPlayer) {
        const playerRider = allRiders.find((r) => r.isPlayer && !r.hasFinished);
        if (
          playerRider &&
          isHumanControlledRider(playerRider) &&
          playerRider.speed <= 1.85 &&
          (playerRider.power ?? 0) < 10
        ) {
          finalTargetWatts = 0;
        }
      }
      return {
        targetPower: finalTargetWatts,
        posture,
        role,
      };
    }

    const orderMeta = getGroupRideOrderMeta(playerTeamOrder);
    const isPullingNow =
      rider.pacelinePhase === 'pulling' ||
      (!myGroup || myGroup.riderIds.length <= 1 || !myGroup.pacelineState);

    // Warmup / Cooldown mode ([1]): when a live human player is riding, teammates smoothly match the
    // player's live speed & road position so the player can spin up or cool down freely before targeting wattage.
    if (orderMeta.matchPlayerSpeed) {
      const playerRider = allRiders.find((r) => r.isPlayer && !r.hasFinished);
      if (!rider.isPlayer && playerRider && isHumanControlledRider(playerRider)) {
        const groupSize = Math.max(1, allRiders.filter((r) => !r.hasFinished).length);
        const sameGroupAsPlayer = Boolean(
          myGroup && myGroup.riderIds.includes(playerRider.id)
        );
        const maxLeadMeters = Math.min(18, Math.max(5.0, groupSize * 2.1));
        const maxLagMeters = Math.max(12, groupSize * 2.4);
        const gapAheadOfPlayer = rider.distance - playerRider.distance;

        const warmupPosture: AeroPosture =
          rider.currentGradient < -0.045 && rider.speed > 15.0
            ? 'super-tuck'
            : isPullingNow && rider.speed > 12.2
            ? 'drops'
            : 'hoods';

        const warmupWatts = computeGroupRideWarmupMatchWatts({
          rider,
          player: playerRider,
          groupSize,
          posture: warmupPosture,
        });

        const isPlayerRotatingOff =
          playerRider.pacelinePhase === 'rotating-off' ||
          (playerRider.playerRotateOffTimer ?? 0) > 0;
        const effectiveWarmupWatts = isPlayerRotatingOff
          ? Math.max(warmupWatts, Math.round(rider.criticalPower * 0.60))
          : warmupWatts;

        // Puller, split-off rider, or rider outside the comfortable envelope around the player matches player directly
        if (
          isPullingNow ||
          !sameGroupAsPlayer ||
          gapAheadOfPlayer > maxLeadMeters ||
          gapAheadOfPlayer < -maxLagMeters
        ) {
          return {
            targetPower: effectiveWarmupWatts,
            posture: warmupPosture,
            role: 'pull',
          };
        }

        // Followers inside the player's paceline hold crisp wheel spacing while capping to player's speed when decelerating/coasting
        // (unless the player is actively rotating off in the bottom channel, in which case the paceline rolls past cleanly)
        const pacelineEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        const playerSlowingOrCoasting =
          !isPlayerRotatingOff &&
          (playerRider.speed < rider.speed - 0.30 || (playerRider.power ?? 0) < 15);
        const matchedFollowWatts = playerSlowingOrCoasting
          ? Math.min(pacelineEval.calculatedWatts, effectiveWarmupWatts)
          : pacelineEval.calculatedWatts;

        return {
          targetPower: Math.max(0, matchedFollowWatts),
          posture: warmupPosture,
          role: 'pull',
        };
      }
    }

    // Group Training Ride Regroup Mode (> 30s split):
    // Front group rides in Z1 recovery waiting; riders behind chase back in Z4 threshold.
    if (rider.groupRideRegroupActive && groups.length > 1) {
      if (myGroupIdx === 0) {
        const z1Watts = Math.round(rider.criticalPower * GROUP_RIDE_REGROUP_FRONT_Z1_RATIO);
        const frontRiders = lookup.groupRidersByIdx[0] ?? [];
        const aheadInFront = frontRiders
          .filter(
            (r) =>
              !r.hasFinished &&
              !isRiderRotatingOff(r) &&
              r.id !== rider.id &&
              r.distance > rider.distance
          )
          .sort((a, b) => a.distance - b.distance)[0];
        let waitWatts = z1Watts;
        if (aheadInFront && aheadInFront.distance - rider.distance <= 4.5) {
          const followZ1 = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed,
            leaderSpeedMps: aheadInFront.speed,
            leaderAvgSpeedMps: aheadInFront.speed,
            groupAvgSpeedMps: myGroup?.avgSpeed ?? aheadInFront.speed,
            isPackDraftMode: true,
            gapMeters: Math.max(2.05, aheadInFront.distance - rider.distance),
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: 'hoods',
            criticalPower: rider.criticalPower,
            wPrimeBal: rider.wPrimeBal,
            isBonked: rider.isBonked,
            targetGapMeters: BIKE_LENGTH + 0.6,
          });
          waitWatts = Math.min(z1Watts, followZ1.targetWatts);
        }
        return {
          targetPower: Math.max(0, waitWatts),
          posture: 'hoods',
          role: 'recover',
        };
      }

      // Trailing group (myGroupIdx > 0): catch up to the front group in Z4 (100% CP)
      const z4Watts = Math.round(rider.criticalPower * GROUP_RIDE_REGROUP_CHASE_Z4_RATIO);
      const frontRiders = (lookup.groupRidersByIdx[0] ?? []).filter((r) => !r.hasFinished);
      const frontTailRider = frontRiders.sort((a, b) => a.distance - b.distance)[0];
      const gapToFrontTail = frontTailRider
        ? frontTailRider.distance - rider.distance
        : (groups[0]?.leadDistance ?? rider.distance) - rider.distance;
      const frontSpeed = groups[0]?.avgSpeed ?? frontTailRider?.speed ?? rider.speed;

      if (frontTailRider && gapToFrontTail <= 12.0 && rider.speed > frontSpeed + 0.25) {
        const dockZ4 = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: frontTailRider.speed,
          leaderAvgSpeedMps: frontSpeed,
          groupAvgSpeedMps: frontSpeed,
          isPackDraftMode: true,
          gapMeters: Math.max(2.05, gapToFrontTail),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower,
          wPrimeBal: rider.wPrimeBal,
          isBonked: rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.6,
        });
        return {
          targetPower: Math.min(z4Watts, dockZ4.targetWatts),
          posture: 'hoods',
          role: 'bridge',
        };
      }

      const isPullerInTrail =
        rider.pacelinePhase === 'pulling' ||
        !myGroup ||
        myGroup.riderIds.length <= 1 ||
        !myGroup.pacelineState;

      if (isPullerInTrail) {
        return {
          targetPower: z4Watts,
          posture: 'drops',
          role: 'bridge',
        };
      }

      const trailFollow = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: Math.max(
          Math.round(rider.criticalPower * 0.72),
          Math.min(Math.round(rider.criticalPower * 1.04), trailFollow.calculatedWatts)
        ),
        posture: 'hoods',
        role: 'bridge',
      };
    }

    if (isPullingNow) {
      const targetPullWatts = computeGroupRidePullWatts(rider, playerTeamOrder);
      const mult = getGroupRidePullMultiplier(playerTeamOrder);
      const pullPosture: AeroPosture =
        rider.currentGradient < -0.045 && rider.speed > 15.0
          ? 'super-tuck'
          : mult >= 1.0 || rider.speed > 11.5
          ? 'drops'
          : 'hoods';
      return {
        targetPower: targetPullWatts,
        posture: pullPosture,
        role: 'pull',
      };
    }

    // Rotating-off or following in the paceline queue
    const pacelineEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
    const followPosture: AeroPosture =
      rider.currentGradient < -0.045 && rider.speed > 15.0
        ? 'super-tuck'
        : rider.pacelinePhase === 'following' && getGroupRidePullMultiplier(playerTeamOrder) >= 1.15 && rider.speed > 12.0
        ? 'drops'
        : 'hoods';
    return {
      targetPower: pacelineEval.calculatedWatts,
      posture: followPosture,
      role: 'pull',
    };
  }

  const activeRoute = getActiveRoute();
  const totalDistanceKm = activeRoute?.totalDistanceKm || 48.5;
  const totalDistMeters = Math.max(1000, totalDistanceKm * 1000);
  const distToGoMeters = Math.max(0, totalDistMeters - rider.distance);

  // WorldTour Sprint Train tactical override (FORMING_TRAIN, IN_TRAIN, PEELING_OFF, LAUNCHING, WHEEL_SURFING)
  if (!rider.isBonked && rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE') {
    const trainDirective = evaluateSprintTrainAiDirective(
      rider,
      allRiders,
      sprintTrainState,
      totalDistMeters
    );
    if (trainDirective) {
      if (trainDirective.followTargetId !== undefined) {
        rider.followTargetId = trainDirective.followTargetId;
      }
      if (rider.sprintTrainStatus === 'PEELING_OFF') {
        rider.pacelinePhase = 'rotating-off';
      } else if (rider.sprintTrainStatus === 'LAUNCHING') {
        rider.pacelinePhase = 'pulling';
        rider.sprintElapsedSeconds = Math.max(0.1, (rider.sprintElapsedSeconds ?? 0) + dtSeconds);
        return {
          targetPower: trainDirective.targetPower,
          posture: trainDirective.posture,
          role: trainDirective.role,
          triggerEmoji: '⚡',
          speech: 'FULL SPRINT!',
        };
      } else if (trainDirective.role === 'pull') {
        rider.pacelinePhase = 'pulling';
      } else if (trainDirective.role === 'draft') {
        rider.pacelinePhase = 'following';
      }
      return {
        targetPower: trainDirective.targetPower,
        posture: trainDirective.posture,
        role: trainDirective.role,
      };
    }
  }

  // Multi-Team ChaseCoalition tactical override (subordinate to active Sprint Trains):
  // Drives dynamic 3km catch-target closing speed, 3-phase above-threshold rotating pulls,
  // outside filtering from deep in the pack, and lateral peel-offs without legacy fixed-wattage caps.
  if (
    !rider.isPlayer &&
    !rider.isBonked &&
    rider.chaseStatus &&
    rider.chaseStatus !== 'IDLE' &&
    rider.chaseStatus !== 'SPENT'
  ) {
    const chaseDirective = evaluateChaseCoalitionAiDirective(rider, myGroup, groups, allRiders);
    if (chaseDirective) {
      if (chaseDirective.followTargetId !== undefined) {
        rider.followTargetId = chaseDirective.followTargetId;
      }
      rider.isRecoveringWPrime = false;
      rider.roleCooldown = 0;
      if (rider.chaseStatus === 'PEELING_OFF') {
        rider.pacelinePhase = 'rotating-off';
      } else if (chaseDirective.role === 'pull') {
        rider.pacelinePhase = 'pulling';
      } else {
        rider.pacelinePhase = 'following';
      }
      return {
        targetPower: chaseDirective.targetPower,
        posture: chaseDirective.posture,
        role: chaseDirective.role,
      };
    }
  }

  // Protected Sprinter / Leader Shelter during Active ChaseCoalition:
  // While our team has active domestiques working in the shared ChaseCoalition paceline,
  // Protected Sprinters and Leaders stay tucked in the peloton draft rather than solo-bridging
  // off the front of their own chase train (except inside the final 1.2km sprint or steep summit finale).
  const activePullingTrain =
    sprintTrainState?.pullingTrainTeam
      ? sprintTrainState.activeTrains[sprintTrainState.pullingTrainTeam]
      : undefined;
  const activePullingIsMountain = activePullingTrain?.trainMode === 'mountain';
  const hasRivalPullingTrain = Boolean(
    activePullingTrain &&
      activePullingTrain.phase === 'PULLING' &&
      sprintTrainState?.pullingTrainTeam &&
      (sprintTrainState.pullingTrainSpeedMps ?? 0) > 0 &&
      rider.team !== sprintTrainState.pullingTrainTeam &&
      (activePullingIsMountain
        ? distToGoMeters > 300
        : distToGoMeters <= 8000 &&
          distToGoMeters > 500 &&
          (rider.currentGradient || 0) < 0.055)
  );
  if (
    !rider.isPlayer &&
    !rider.isBonked &&
    !hasRivalPullingTrain &&
    myGroup?.chaseCoalition?.active &&
    (rider.isProtectedSprinter ||
      (rider.team && myGroup.chaseCoalition.eligibleTeams.includes(rider.team))) &&
    distToGoMeters > 1200 &&
    !((rider.currentGradient || 0) >= 0.055 && distToGoMeters <= 4000) &&
    (rider.isProtectedSprinter ||
      rider.teamRole === 'leader' ||
      rider.teamRole === 'secondary-leader' ||
      rider.teamRole === 'third-leader')
  ) {
    const coalitionHasActiveChasers =
      myGroup.chaseCoalition.pacelineRiderIds.length > 0 ||
      myGroup.chaseCoalition.filteringRiderIds.length > 0;
    if (coalitionHasActiveChasers) {
      const shelterEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      const needsLatch = (rider.draftBenefit || 0) < 0.18;
      const shelterCap = Math.round(
        rider.criticalPower *
          ((rider.currentGradient || 0) > 0.03 ? 1.06 : needsLatch ? 1.04 : 0.96)
      );
      rider.pacelinePhase = 'following';
      const shelterPosture: AeroPosture =
        (rider.currentGradient || 0) < -0.045 && rider.speed > 15.0
          ? 'super-tuck'
          : myGroup.chaseCoalition.phase !== 'LEASH' || rider.speed > 12.5
          ? 'drops'
          : 'hoods';
      return {
        targetPower: Math.min(shelterCap, shelterEval.calculatedWatts),
        posture: shelterPosture,
        role: 'draft',
      };
    }
  }

  // Late-attack pursuit for fresh non-train AI sprint domestiques inside the final 5km:
  // If a flyer jumps >= 10m off the front on a sprint approach, the freshest non-train domestique
  // from each rival squad protecting a sprinter/leader ramps to 110-124% CP to reel them back in.
  if (
    !rider.isPlayer &&
    !rider.isBonked &&
    !rider.isUserTeam &&
    rider.teamRole === 'domestique' &&
    rider.team &&
    myGroup &&
    myGroupIdx <= 1 &&
    distToGoMeters <= 5000 &&
    distToGoMeters > 800 &&
    sprintTrainState &&
    (sprintTrainState.lateAttackGapM ?? 0) >= 10 &&
    rider.team !== sprintTrainState.lateAttackTeam &&
    !sprintTrainState.activeTrains[rider.team]
  ) {
    const riderWPrimeRatio =
      rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
    if (riderWPrimeRatio >= 0.25) {
      const groupIdSet = new Set(myGroup.riderIds);
      const hasProtectedLeaderInGroup = allRiders.some(
        (r) =>
          !r.hasFinished &&
          !r.isBonked &&
          r.id !== rider.id &&
          r.team === rider.team &&
          groupIdSet.has(r.id) &&
          (r.isProtectedSprinter || r.teamRole === 'leader' || (r.maxSprintPower || 0) >= 1150)
      );
      if (hasProtectedLeaderInGroup) {
        // Nominate the freshest eligible domestique on this team in the group so only 1 works at a time
        let bestDomId = rider.id;
        let bestDomScore = riderWPrimeRatio * 1000 + rider.distance * 0.01;
        for (const r of allRiders) {
          if (
            r.hasFinished ||
            r.isBonked ||
            r.isPlayer ||
            r.team !== rider.team ||
            r.teamRole !== 'domestique' ||
            !groupIdSet.has(r.id) ||
            (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE')
          ) {
            continue;
          }
          const rW = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
          if (rW < 0.25) continue;
          const score = rW * 1000 + r.distance * 0.01;
          if (score > bestDomScore || (score === bestDomScore && r.id < bestDomId)) {
            bestDomScore = score;
            bestDomId = r.id;
          }
        }
        if (bestDomId === rider.id) {
          const gapM = sprintTrainState.lateAttackGapM ?? 10;
          const cp = Math.max(200, rider.criticalPower || 320);
          const chaseRatio = gapM >= 40 ? 1.24 : gapM >= 22 ? 1.18 : 1.12;
          const chasePower = Math.round(cp * chaseRatio);
          rider.pacelinePhase = 'pulling';
          rider.followTargetId = null;
          return {
            targetPower: chasePower,
            posture: 'aero-tuck',
            role: 'pull',
          };
        }
      }
    }
  }

  // Peloton Surge-Matching Response to an active PULLING Sprint Train (inside 8km to 500m):
  // When any team's sprint train hits the front and pulls hard, other riders in the same group
  // (or within ~60m behind) actively pay W' above threshold to hold the wheel and close any
  // opening gap rather than staying passively capped at 90% CP and handing away a free breakaway.
  if (
    !rider.isPlayer &&
    !rider.isBonked &&
    hasRivalPullingTrain &&
    sprintTrainState &&
    (!rider.sprintTrainStatus || rider.sprintTrainStatus === 'IDLE') &&
    !rider.playerOrderedBreakaway
  ) {
    const pullingFrontZ = sprintTrainState.pullingTrainFrontZ ?? rider.distance;
    const pullingTailZ = sprintTrainState.pullingTrainTailZ ?? pullingFrontZ;
    const trainSpeedMps = sprintTrainState.pullingTrainSpeedMps ?? 0;
    const inPullingGroup = Boolean(
      myGroup &&
        sprintTrainState.pullingTrainGroupId !== undefined &&
        myGroup.id === sprintTrainState.pullingTrainGroupId
    );
    const behindTrainFrontM = pullingFrontZ - rider.distance;
    const nearPullingTrain = behindTrainFrontM >= -4 && behindTrainFrontM <= 60;
    if (inPullingGroup || nearPullingTrain) {
      const riderWPrimeRatio =
        rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
      const gapToTailM = Math.max(0, pullingTailZ - rider.distance);
      if (
        riderWPrimeRatio > 0.14 &&
        (trainSpeedMps > (rider.speed || 0) - 0.35 || gapToTailM > 1.5)
      ) {
        const cp = Math.max(200, rider.criticalPower || 320);
        const pmax = Math.max(cp * 1.6, rider.maxSprintPower || 1100);
        const closingBoostMps =
          gapToTailM > 1.2
            ? Math.min(1.55, Math.max(0.22, gapToTailM * 0.10))
            : 0.12;
        const desiredSpeedMps = trainSpeedMps + closingBoostMps;
        const exposedChaser = gapToTailM >= 5 && (rider.draftBenefit || 0) < 0.18;
        const surgePosture: AeroPosture = exposedChaser ? 'aero-tuck' : 'drops';
        const requiredWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed || trainSpeedMps,
          targetSpeedMps: desiredSpeedMps,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: surgePosture,
          crr: rider.currentCrr,
          accelTimeConstantSec: 1.0,
          maxAccelMps2: 1.4,
        });
        const isHighPriorityResponder = Boolean(
          rider.isProtectedSprinter ||
            rider.teamRole === 'leader' ||
            rider.teamRole === 'secondary-leader' ||
            (rider.maxSprintPower || 0) >= 1120 ||
            (rider.teamRole === 'domestique' && gapToTailM <= 20)
        );
        const isClimbingSurge = (rider.currentGradient || 0) >= 0.055 || activePullingIsMountain;
        const lowReserve = riderWPrimeRatio < 0.25;
        const cpRatioCap = isClimbingSurge
          ? lowReserve
            ? 1.06
            : gapToTailM >= 8
            ? 1.22
            : 1.16
          : isHighPriorityResponder
          ? lowReserve
            ? 1.18
            : gapToTailM >= 8
            ? 1.46
            : 1.36
          : lowReserve
          ? 1.12
          : gapToTailM >= 8
          ? 1.34
          : 1.25;
        const surgeCap = Math.min(Math.round(pmax * 0.88), Math.round(cp * cpRatioCap));
        const proactiveFloor =
          gapToTailM >= 4
            ? Math.round(cp * 1.08)
            : gapToTailM >= 1.5 && trainSpeedMps > (rider.speed || 0) + 0.15
            ? Math.round(cp * 0.98)
            : 0;
        const targetPower = Math.max(
          0,
          Math.min(surgeCap, Math.max(proactiveFloor, Math.round(requiredWatts)))
        );
        rider.isRecoveringWPrime = false;
        rider.roleCooldown = 0;
        rider.pacelinePhase = exposedChaser ? 'pulling' : 'following';
        return {
          targetPower,
          posture: surgePosture,
          role: exposedChaser ? 'pull' : 'draft',
        };
      }
    }
  }

  const isInsideFinal1500m = distToGoMeters <= 1500;
  const isSolo = myGroup ? myGroup.riderIds.length === 1 : true;
  const lateSoloWindowMeters = Math.min(5000, totalDistMeters * 0.15);
  const isInLateSoloFinishWindow = distToGoMeters <= lateSoloWindowMeters;
  const isLateSoloFinishPush =
    isInLateSoloFinishWindow &&
    !rider.isBonked &&
    myGroupIdx === 0 &&
    (isSolo || (rider.targetRole === 'attack' && (!myGroup || myGroup.riderIds.length <= 2)));
  syncPlayerOrderedBreakawayLifecycle(rider, allRiders, lookup, myGroupIdx);

  const allowUserTeamAutoCoalition =
    hasExplicitPlayerTeamOrder !== undefined
      ? !hasExplicitPlayerTeamOrder
      : playerTeamOrder === undefined;
  const isTeamDomestique = rider.raceMode === 'team' && rider.teamRole === 'domestique' && !isSolo && !!myGroup;
  const isCommittedPlayerBreakaway = Boolean(rider.playerOrderedBreakaway && !rider.isBonked);
  const isMotivatedSmallLeadBreakaway =
    rider.stageJob === 'breakaway' &&
    myGroupIdx === 0 &&
    (!myGroup || myGroup.riderIds.length <= 6) &&
    !rider.isBonked;
  const useDeepBreakawayThresholds = isMotivatedSmallLeadBreakaway || isCommittedPlayerBreakaway;
  const wPrimeRatio = (rider.wPrimeMax && rider.wPrimeMax > 0) ? rider.wPrimeBal / rider.wPrimeMax : 1.0;

  // Check if this domestique is actively assigned to a URGENT / FULL_GAS peloton chase coalition:
  // overrides individual W' and glycogen self-preservation so they pull sacrificially down to < 10% W'.
  const pelotonChaseThreatTop =
    isTeamDomestique && myGroupIdx > 0 && myGroup && lookup.isTeamPelotonByIdx[myGroupIdx]
      ? evaluateBreakawayThreatForGroup(groups[0], myGroup, allRiders, totalDistanceKm)
      : null;
  const isFlatOrRollingChaseTop = Boolean(
    pelotonChaseThreatTop &&
      pelotonChaseThreatTop.gapMeters > 18 &&
      (pelotonChaseThreatTop.terrainKind === 'flat' || pelotonChaseThreatTop.terrainKind === 'rolling')
  );
  const isFlatSoloChaseTop = Boolean(
    isFlatOrRollingChaseTop && pelotonChaseThreatTop?.isSoloOrMicroBreak
  );
  const isHighUrgencyChaseTop = Boolean(
    pelotonChaseThreatTop &&
      pelotonChaseThreatTop.gapMeters > 18 &&
      (pelotonChaseThreatTop.chaseState === 'URGENT' || pelotonChaseThreatTop.chaseState === 'FULL_GAS')
  );
  const isFullGasChaseTop = Boolean(
    pelotonChaseThreatTop &&
      pelotonChaseThreatTop.gapMeters > 18 &&
      pelotonChaseThreatTop.chaseState === 'FULL_GAS'
  );
  const isDesignatedCoalitionChaseDom = Boolean(
    (isHighUrgencyChaseTop || isFlatSoloChaseTop) &&
      !rider.isPlayer &&
      (!rider.isUserTeam || allowUserTeamAutoCoalition) &&
      myGroup &&
      getDesignatedControllingPacerIdsForGroup(myGroup, allRiders, groups, {
        allowUserTeamAutoCoalition,
      }).has(rider.id)
  );

  // Hysteresis W' Energy-Saving State (< 20% trigger -> >= 30% exit, deeper 12%->22% for breakaways in small lead groups & Command 4 breaks)
  // Bypassed inside the final 1.5km, during a late solo finish push (final 5km / 15%),
  // or for chase-coalition domestiques in URGENT / FULL_GAS pursuit.
  const wasRecovering = !!rider.isRecoveringWPrime;
  const recoverEnter = useDeepBreakawayThresholds ? 0.12 : 0.20;
  const recoverExit = useDeepBreakawayThresholds ? 0.22 : 0.30;
  if (
    rider.isBonked ||
    isInsideFinal1500m ||
    isLateSoloFinishPush ||
    isDesignatedCoalitionChaseDom ||
    (isTeamDomestique && !useDeepBreakawayThresholds)
  ) {
    rider.isRecoveringWPrime = false;
  } else if (wPrimeRatio < recoverEnter) {
    rider.isRecoveringWPrime = true;
  } else if (wPrimeRatio >= recoverExit) {
    rider.isRecoveringWPrime = false;
  }
  const isRecoveringTransition = wasRecovering !== !!rider.isRecoveringWPrime;

  const decision = computeAiDecision(
    rider,
    allRiders,
    groups,
    lookup,
    dtSeconds,
    myGroup,
    myGroupIdx,
    playerTeamOrder,
    upcomingBanners,
    aiDrainMultiplier,
    hasExplicitPlayerTeamOrder,
    teamTacticsContext
  );

  if (decision.role !== 'attack') {
    clearBannerContestSprint(rider);
  }
  if (
    decision.role !== 'attack' &&
    decision.role !== 'bridge' &&
    decision.role !== 'follow-attack' &&
    rider.attackReactionDelay === undefined
  ) {
    rider.attackReactionTargetId = undefined;
  }

  // 1. Pull <-> Draft Role Switch Cooldown (18s hysteresis)
  // Urgent roles ('attack', 'bridge', 'follow-attack', 'recover', 'super-tuck'), W' recovery transitions,
  // motivated small-group breakaway riders, late solo finish pushes, and active player Team Orders in-group bypass this cooldown immediately.
  const isPullOrDraftNext = decision.role === 'pull' || decision.role === 'draft';
  const isPullOrDraftPrev = rider.targetRole === 'pull' || rider.targetRole === 'draft';
  const isActiveTeamOrderedDom =
    rider.raceMode === 'team' &&
    rider.teamRole === 'domestique' &&
    Boolean(playerTeamOrder) &&
    Boolean(
      myGroupMemberSet &&
        allRiders.some((r) => r.isPlayer && r.team === rider.team && !r.hasFinished && myGroupMemberSet.has(r.id))
    );

  const isPelotonChaseTractor = Boolean(
    isTeamDomestique &&
      (!rider.isUserTeam || allowUserTeamAutoCoalition) &&
      !rider.isPlayer &&
      myGroupIdx > 0 &&
      myGroup &&
      lookup.isTeamPelotonByIdx[myGroupIdx] &&
      (decision.role === 'pull' || rider.targetRole === 'pull')
  );

  const isActiveTrainRider = Boolean(
    rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE'
  );
  const isPostDisbandLowWRecovery = Boolean(
    !isActiveTrainRider &&
      !rider.isPlayer &&
      (rider.roleCooldown ?? 0) > 0 &&
      rider.targetRole === 'draft' &&
      decision.role === 'pull' &&
      (rider.isPullOrderRecovering || wPrimeRatio < 0.35)
  );

  const isPilotedLeader = Boolean(rider.pilotedByRiderId && !rider.isBonked);
  if (isPostDisbandLowWRecovery && !isPilotedLeader) {
    decision.role = 'draft';
    const evalDraft = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    decision.targetPower = evalDraft.calculatedWatts;
    decision.posture = 'hoods';
  } else if (
    isRecoveringTransition ||
    isPilotedLeader ||
    (isActiveTeamOrderedDom && !rider.isPullOrderRecovering) ||
    isActiveTrainRider ||
    useDeepBreakawayThresholds ||
    isPelotonChaseTractor ||
    isDesignatedCoalitionChaseDom ||
    isLateSoloFinishPush
  ) {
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
  // Riders avoid bonking (< 18% W', or < 10% for motivated small-group breakaways, Command 4 breaks, & active peloton chase tractors)
  // UNLESS inside the final 1.5km, executing a late solo finish push, OR executing a sacrificial FULL_GAS / DRILL IT pull
  // (where paceline anti-bottlenecking / train peel-off swings them off the instant W' drops below 10%).
  const isSacrificialTrainDrillPuller = Boolean(
    rider.sprintTrainFullGas &&
      rider.sprintTrainSlotIndex === 0 &&
      (rider.sprintTrainStatus === 'IN_TRAIN' || rider.sprintTrainStatus === 'FORMING_TRAIN') &&
      decision.role === 'pull' &&
      wPrimeRatio >= TEAM_TACTICS_CONFIG.drillIt.peelOffWPrimeRatio
  );
  const isSacrificialFullGasPuller = Boolean(
    (isFullGasChaseTop && isDesignatedCoalitionChaseDom && decision.role === 'pull' && wPrimeRatio >= 0.08) ||
      isSacrificialTrainDrillPuller
  );
  const isDesperate = isInsideFinal1500m || isLateSoloFinishPush || isSacrificialFullGasPuller;
  const isCommittedAfterDecision = Boolean(rider.playerOrderedBreakaway && !rider.isBonked);
  const bonkAvoidThreshold = isPilotedLeader
    ? PELOTON_POSITIONING_CONFIG.domestiquePilot.bonkSafeWPrimeFloor
    : useDeepBreakawayThresholds ||
      isCommittedAfterDecision ||
      (isPelotonChaseTractor && decision.role === 'pull') ||
      (isDesignatedCoalitionChaseDom && decision.role === 'pull')
      ? 0.10
      : 0.18;

  if (!isDesperate && !rider.isBonked && wPrimeRatio < bonkAvoidThreshold) {
    if (decision.role === 'attack' || decision.role === 'bridge' || decision.role === 'follow-attack') {
      rider.chaseCommitTimer = 0;
      rider.attackCommitTimer = 0;
      clearBannerContestSprint(rider);
      if (isSolo) {
        decision.role = 'recover';
        decision.posture = 'hoods';
        decision.targetPower = Math.round(rider.criticalPower * (rider.playerOrderedBreakaway ? 0.86 : 0.75));
      } else {
        if (rider.playerOrderedBreakaway && !rider.playerOrderedBreakawayHasSeparated) {
          resetPlayerOrderedBreakaway(rider);
        }
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        decision.role = 'draft';
        decision.posture = 'hoods';
        decision.targetPower = Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90));
      }
    } else if (decision.targetPower > rider.criticalPower * 0.92) {
      decision.targetPower = Math.round(rider.criticalPower * 0.90);
    }
  } else if (
    isLateSoloFinishPush &&
    !isInsideFinal1500m &&
    !rider.isBonked &&
    wPrimeRatio < FINISH_W_PRIME_TARGET_RESERVE_RATIO &&
    decision.targetPower > rider.criticalPower
  ) {
    // Late solo finish push safety floor: never drain past the 3.5% reserve before the final 1.5km
    decision.targetPower = Math.round(rider.criticalPower);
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

function findUnder200mContestedBanner(
  rider: RiderState,
  routeBanners: CourseBanner[],
  allRiders: RiderState[],
  isSprinterPhenotype: boolean
): CourseBanner | undefined {
  // Single-day races (Classics, Monuments, Worlds) have no intermediate classification jerseys
  if (rider.isOneDayRace) return undefined;

  const nextSprint = routeBanners.find(
    (b) => b.type === 'sprint' && b.distanceKm * 1000 > rider.distance && b.distanceKm * 1000 - rider.distance <= 200
  );
  if (nextSprint && getRemainingBannerPointsPlaces(nextSprint, allRiders) > 0) {
    const wantsSprint =
      rider.stageJob === 'earn-sprint-points' ||
      rider.stageJob === 'protect-sprint' ||
      rider.teamTarget === 'sprint' ||
      isSprinterPhenotype;
    if (wantsSprint) return nextSprint;
  }
  const nextKom = routeBanners.find(
    (b) => b.type === 'kom' && b.distanceKm * 1000 > rider.distance && b.distanceKm * 1000 - rider.distance <= 200
  );
  if (nextKom && getRemainingBannerPointsPlaces(nextKom, allRiders) > 0) {
    const wantsKom =
      rider.stageJob === 'earn-kom-points' ||
      rider.stageJob === 'protect-kom' ||
      rider.teamTarget === 'kom' ||
      hasPhenotype(rider, 'climber') ||
      rider.archetype === 'climber';
    if (wantsKom) return nextKom;
  }
  return undefined;
}

function isUnder200mContestingBannerOrFinish(
  rider: RiderState,
  distToGoMeters: number,
  routeBanners: CourseBanner[],
  allRiders: RiderState[],
  isSprinterPhenotype: boolean
): boolean {
  if (distToGoMeters <= 200) {
    return true;
  }
  return findUnder200mContestedBanner(rider, routeBanners, allRiders, isSprinterPhenotype) !== undefined;
}

function computeAiDecision(
  rider: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  lookup: PelotonGroupLookup,
  dtSeconds: number,
  myGroup: PelotonGroup | undefined,
  myGroupIdxGlobal: number,
  playerTeamOrder?: TeamOrder,
  upcomingBanners?: CourseBanner[],
  aiDrainMultiplier = 1.0,
  hasExplicitPlayerTeamOrder?: boolean,
  teamTacticsContext?: TeamTacticsContextState
): { targetPower: number; posture: AeroPosture; role: TacticalRole; triggerEmoji?: string; speech?: string } {
  const allowUserTeamAutoCoalition =
    hasExplicitPlayerTeamOrder !== undefined
      ? !hasExplicitPlayerTeamOrder
      : playerTeamOrder === undefined;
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
  const hasActiveGroupPassTracking = rider.prevGroupPosition !== undefined;
  const isTeamFirstQuarterRestricted =
    rider.raceMode === 'team' &&
    totalDistanceKm > 10 &&
    raceProgress < 0.25 &&
    rider.stageJob !== 'breakaway';

  const progressAttackMultiplier = getRaceProgressAttackMultiplier(
    raceProgress,
    isTeamFirstQuarterRestricted,
    rider.stageJob === 'breakaway' || hasPhenotype(rider, 'breakaway')
  );
  const baseHarmonyAttackFactor = getGroupHarmonyAttackFactor(myGroup?.harmony);
  const harmonyAttackFactor = raceProgress >= 0.90 ? Math.max(1.0, baseHarmonyAttackFactor) : baseHarmonyAttackFactor;
  const combinedAttackFactor = progressAttackMultiplier * harmonyAttackFactor;

  // Decrement attack cooldown timer if active
  if (rider.attackCooldown && rider.attackCooldown > 0) {
    rider.attackCooldown = Math.max(0, rider.attackCooldown - dtSeconds);
  }

  // Tick attack reaction delay if rider decided to follow an attack (1-3s delay)
  if (rider.attackReactionDelay !== undefined) {
    const reactionTarget = rider.attackReactionTargetId
      ? lookup.riderById.get(rider.attackReactionTargetId)
      : undefined;
    if (
      reactionTarget &&
      (reactionTarget.targetRole === 'draft' ||
        reactionTarget.targetRole === 'recover' ||
        reactionTarget.hasFinished ||
        reactionTarget.isBonked ||
        (isTeamFirstQuarterRestricted && !isTopTenRatedInField(reactionTarget, allRiders)))
    ) {
      rider.attackReactionDelay = undefined;
      rider.attackReactionTargetId = undefined;
    }
  }

  if (rider.attackReactionDelay !== undefined) {
    rider.attackReactionDelay -= dtSeconds;
    if (rider.attackReactionDelay <= 0) {
      rider.attackReactionDelay = undefined;
      if (wPrimeRatio >= 0.40 && !rider.isBonked && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        // 1-3s reaction delay elapsed: enter follow-attack to catch the attacker's wheel/group
        const speeches = ['Covering the move!', 'On your wheel!', 'Closing the gap!', 'Following the jump!'];
        const chosenSpeech = speeches[Math.floor(Math.random() * speeches.length)];
        rider.chaseCommitTimer = 10.0;
        if (rider.attackReactionTargetId) {
          rider.followTargetId = rider.attackReactionTargetId;
        }
        const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
        tryApplyDirectStatusEmoji(rider, '⚡', 2.0, 20.0);
        return {
          targetPower: followEval.calculatedWatts,
          posture:
            followEval.calculatedWatts > rider.criticalPower * 1.55
              ? 'standing'
              : followEval.calculatedWatts < rider.criticalPower * 0.90
                ? 'hoods'
                : 'drops',
          role: 'follow-attack',
          triggerEmoji: '⚡',
          speech: chosenSpeech,
        };
      }
    }
  }

  const distToGoMeters = Math.max(0, (totalDistanceKm - distanceKm) * 1000);
  let closestBehindDistance = -Infinity;
  let hasApproachingRiderBehind15m = false;
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.id === rider.id) continue;
    const d = r.distance;
    if (d < rider.distance) {
      if (d > closestBehindDistance) closestBehindDistance = d;
      if (rider.distance - d <= 15.0) hasApproachingRiderBehind15m = true;
    }
  }
  const gapOffFront = closestBehindDistance !== -Infinity ? rider.distance - closestBehindDistance : 50.0;
  const isDesperateSitu = distToGoMeters <= 1500;
  const lateSoloWindowMeters = Math.min(5000, totalDistMeters * 0.15);
  const isInLateSoloFinishWindow = distToGoMeters <= lateSoloWindowMeters;
  const isSoloNow = myGroup ? myGroup.riderIds.length === 1 : true;
  const myGroupIdxForAttack = myGroupIdxGlobal;

  const myGroupRidersEarly = myGroupIdxGlobal !== -1 ? lookup.groupRidersByIdx[myGroupIdxGlobal] : [];
  const sameGroupLeaderForAttackDefer =
    distToGoMeters <= 1200
      ? findActiveSameGroupLeaderToDeferTo(rider, myGroupRidersEarly, allRiders, undefined, distToGoMeters)
      : undefined;

  const isSoloOffFrontLate =
    isInLateSoloFinishWindow &&
    !rider.isBonked &&
    !sameGroupLeaderForAttackDefer &&
    myGroupIdxForAttack === 0 &&
    (isSoloNow || (rider.targetRole === 'attack' && (!myGroup || myGroup.riderIds.length <= 2) && gapOffFront >= 12));

  const routeBannersEarly = upcomingBanners ?? activeRoute?.banners ?? [];

  // Post-banner sit-up drift:
  // When a non-breakaway rider has just crossed an intermediate Sprint or KOM banner and opened a gap ahead
  // of their group, they sit up on the hoods at ~58% CP until reabsorbed by the group behind.
  if (rider.postBannerDriftRemainingSec !== undefined && rider.postBannerDriftRemainingSec > 0) {
    rider.postBannerDriftRemainingSec = Math.max(0, rider.postBannerDriftRemainingSec - dtSeconds);
    const hasBreakawayIntentNow =
      rider.stageJob === 'breakaway' ||
      Boolean(rider.playerOrderedBreakaway) ||
      (Boolean(rider.isUserTeam) && playerTeamOrder === 'break');
    const isReabsorbedInPack =
      !isSoloNow &&
      Boolean(
        myGroup &&
          myGroup.riderIds.length >= 2 &&
          (rider.distance <= myGroup.leadDistance - 1.0 || gapOffFront <= 2.5)
      );
    const noTrailingGroupInSight =
      closestBehindDistance === -Infinity || rider.distance - closestBehindDistance > 85.0;

    if (
      hasBreakawayIntentNow ||
      isReabsorbedInPack ||
      noTrailingGroupInSight ||
      rider.postBannerDriftRemainingSec <= 0 ||
      distToGoMeters <= 1500
    ) {
      rider.postBannerDriftRemainingSec = undefined;
    } else {
      rider.roleCooldown = 12.0;
      const isDescent = (rider.currentGradient || 0) < -0.015;
      return {
        targetPower: isDescent ? 0 : Math.round(rider.criticalPower * 0.58),
        posture: 'hoods',
        role: isSoloNow ? 'recover' : 'draft',
      };
    }
  }

  // Active intermediate Sprint / KOM banner contest resolution:
  // Keeps the rider sprinting all the way to the banner line while points remain, and immediately
  // sits them up upon crossing the banner (or once all points are claimed) to drift back into their group
  // UNLESS they are already in an established breakaway group or assigned a breakaway job/order.
  if (rider.contestingBannerDistanceMeters !== undefined && distanceKm < totalDistanceKm - 0.5) {
    const bannerMeters = rider.contestingBannerDistanceMeters;
    const bannerType = rider.contestingBannerType ?? 'sprint';
    const contestedBanner =
      (rider.contestingBannerId
        ? routeBannersEarly.find((b) => b.id === rider.contestingBannerId)
        : undefined) ?? {
        id: rider.contestingBannerId ?? 'contested-banner',
        name: 'Banner',
        type: bannerType,
        distanceKm: bannerMeters / 1000,
      };
    const distToBannerM = bannerMeters - rider.distance;
    const bannerPointsRemain = getRemainingBannerPointsPlaces(contestedBanner, allRiders) > 0;

    if (
      distToBannerM > 0 &&
      distToBannerM <= 450 &&
      bannerPointsRemain &&
      !rider.isBonked &&
      wPrimeRatio >= 0.08 &&
      !sameGroupLeaderForAttackDefer
    ) {
      const bannerSprintWatts =
        bannerType === 'kom'
          ? Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48))
          : calculateSprintPower(rider);
      return {
        targetPower: bannerSprintWatts,
        posture: 'standing',
        role: 'attack',
        triggerEmoji: bannerType === 'kom' ? '🔴' : '🟢',
      };
    }

    // Banner line crossed (or all points at the banner were just claimed, or rider ran out of W'):
    clearBannerContestSprint(rider);
    rider.attackCommitTimer = 0;
    rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 25.0);

    const hasBreakawayJobOrOrder =
      rider.stageJob === 'breakaway' ||
      Boolean(rider.playerOrderedBreakaway) ||
      (Boolean(rider.isUserTeam) && playerTeamOrder === 'break');

    let myGroupTailDist = rider.distance;
    if (myGroup && myGroupIdxGlobal !== -1) {
      const gRiders = lookup.groupRidersByIdx[myGroupIdxGlobal];
      for (let i = 0; i < gRiders.length; i++) {
        if (gRiders[i].distance < myGroupTailDist) {
          myGroupTailDist = gRiders[i].distance;
        }
      }
    }
    const trailingGroupLeadDist =
      myGroupIdxGlobal === 0 && groups.length >= 2 ? groups[1].leadDistance : -Infinity;
    const establishedBreakSeparationM =
      trailingGroupLeadDist !== -Infinity ? myGroupTailDist - trailingGroupLeadDist : 0;
    const isInEstablishedBreakawayGroup =
      myGroupIdxGlobal === 0 &&
      groups.length >= 2 &&
      Boolean(
        myGroup &&
          ((myGroup.riderIds.length >= 2 &&
            myGroup.riderIds.length <= 8 &&
            establishedBreakSeparationM >= 18.0) ||
            (myGroup.riderIds.length === 1 && establishedBreakSeparationM >= 45.0))
      );

    const stageProfileForBanner = analyzeStageProfile(activeRoute, routeBannersEarly);
    const isGcMoveOnBiggestClimb =
      bannerType === 'kom' &&
      rider.stageJob === 'gain-gc' &&
      Boolean(
        stageProfileForBanner.biggestClimbSectorId &&
          sector.id === stageProfileForBanner.biggestClimbSectorId
      );

    if (hasBreakawayJobOrOrder || isInEstablishedBreakawayGroup || isGcMoveOnBiggestClimb) {
      if (isGcMoveOnBiggestClimb) {
        return {
          targetPower: Math.round(rider.criticalPower * 1.04),
          posture: rider.currentGradient > 0.06 ? 'standing' : 'hoods',
          role: 'pull',
          triggerEmoji: '🟡',
        };
      }
      if (
        myGroup &&
        myGroup.riderIds.length >= 2 &&
        myGroup.riderIds.length <= 8 &&
        (myGroupIdxGlobal === 0 || hasBreakawayJobOrOrder)
      ) {
        const breakPull = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: breakPull.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🔥',
        };
      }
      if (hasBreakawayJobOrOrder && wPrimeRatio >= 0.30) {
        return {
          targetPower: Math.round(rider.criticalPower * 1.08),
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🔥',
          speech: 'Pressing on into the breakaway!',
        };
      }
    }

    // Default post-banner behavior: sit up and drift back into the group!
    rider.roleCooldown = 14.0;
    const needsDriftBackToGroup =
      (isSoloNow && closestBehindDistance !== -Infinity && rider.distance - closestBehindDistance <= 85.0) ||
      gapOffFront > 2.5;

    if (needsDriftBackToGroup) {
      rider.postBannerDriftRemainingSec = 12.0;
      const isDescent = (rider.currentGradient || 0) < -0.015;
      return {
        targetPower: isDescent ? 0 : Math.round(rider.criticalPower * 0.58),
        posture: 'hoods',
        role: isSoloNow ? 'recover' : 'draft',
        speech: 'Sitting up after the banner!',
      };
    }

    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    return {
      targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
      posture: 'hoods',
      role: 'draft',
      speech: 'Sitting up after the banner!',
    };
  }

  // Active attack persistence:
  // Riders who launch at >= 60% W' commit down to ~22% W' (or ~10% W' for Command 4 breakaway launches, deeper inside final 1.5km) before backing off.
  // Late solo / off-front attackers inside the final 5km (or final 15%) bypass passive settled breakaway drop-down and flow into W'-to-finish metering.
  if (
    rider.targetRole === 'attack' &&
    distanceKm < totalDistanceKm - 0.5 &&
    !sameGroupLeaderForAttackDefer &&
    !isSoloOffFrontLate
  ) {
    const attackBailoutWPrime = isDesperateSitu
      ? 0.05
      : rider.playerOrderedBreakaway
        ? 0.10
        : 0.22;
    // Condition 1: W' balance depleted below commitment floor or bonked -> conclude attack
    if (wPrimeRatio < attackBailoutWPrime || rider.isBonked) {
      const priorFailures = rider.failedAttackCount ?? 0;
      rider.attackCooldown = 45.0 * (1 + priorFailures * 0.75); // Escalating cooldown (45s, 78.75s, 112.5s...)
      rider.failedAttackCount = priorFailures + 1;
      rider.attackCommitTimer = 0;
      if (isSoloNow) {
        return {
          targetPower: Math.round(rider.criticalPower * (rider.playerOrderedBreakaway ? 0.86 : 0.75)),
          posture: 'hoods',
          role: 'recover',
          triggerEmoji: '💧',
          speech: "Backing off to recover!",
        };
      }
      if (rider.playerOrderedBreakaway && !rider.playerOrderedBreakawayHasSeparated) {
        resetPlayerOrderedBreakaway(rider);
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

    // Condition 2: Clean breakaway gap established (>= 20m ahead once initial commit completes, or >= 35m clear)
    const chasingGroupGap =
      myGroupIdxForAttack === 0 &&
      myGroup &&
      myGroup.riderIds.length <= 6 &&
      groups.length >= 2
        ? rider.distance - groups[1].leadDistance
        : gapOffFront;
    const isBreakEstablished =
      ((rider.attackCommitTimer ?? 0) <= 0 && (gapOffFront >= 20.0 || chasingGroupGap >= 20.0)) ||
      gapOffFront >= 35.0 ||
      chasingGroupGap >= 35.0;
    if (isBreakEstablished) {
      // Successfully established breakaway: reset failed attack counter, lock attack cooldown floor to prevent pull<->attack chatter, and settle into breakaway tempo
      rider.failedAttackCount = 0;
      rider.attackCommitTimer = 0;
      rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 40.0);
      if (
        (rider.stageJob === 'breakaway' &&
          myGroupIdxForAttack === 0 &&
          myGroup &&
          myGroup.riderIds.length >= 2 &&
          myGroup.riderIds.length <= 6) ||
        (rider.playerOrderedBreakaway && myGroup && myGroup.riderIds.length >= 2)
      ) {
        const breakPull = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: breakPull.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🔥',
          speech: 'Breakaway established! Settle in!',
        };
      }
      const settledMult =
        rider.playerOrderedBreakaway ||
        (rider.stageJob === 'breakaway' && myGroupIdxForAttack === 0 && (!myGroup || myGroup.riderIds.length <= 6))
          ? 1.08
          : 1.03;
      return {
        targetPower: Math.round(rider.criticalPower * settledMult),
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '⚡',
        speech: 'Breakaway established! Settle in!',
      };
    }

    // Condition 3: Two-stage active attack (85% max sprint punch -> 128% CP clearance until established)
    const activeAttack = computeActiveAttackDecision({
      rider,
      clearGapM: Math.max(gapOffFront, chasingGroupGap),
      wPrimeRatio,
    });
    return {
      targetPower: activeAttack.targetPower,
      posture: activeAttack.posture,
      role: 'attack',
      triggerEmoji: '⚡',
      speech: undefined,
    };
  }

  // Active bridge / follow-attack persistence & Team Race squad status (computed in single zero-allocation scan):
  let myTeamLeader: RiderState | undefined;
  let myTeamLeaderAnyMode: RiderState | undefined;
  let focusedUserTeammate: RiderState | undefined;
  let protectedLeaderEarly: RiderState | undefined;
  let teammateAttackingAnywhere = false;
  let teammateChasingAnywhere = false;
  let teammateChasingAnyState = false;
  let teammateInFrontGroup = false;
  const isTeamModeRider = rider.raceMode === 'team';
  const myTeamName = rider.team;

  if (myTeamName) {
    for (let i = 0; i < allRiders.length; i++) {
      const r = allRiders[i];
      if (r.team !== myTeamName) continue;
      if (!myTeamLeaderAnyMode && r.teamRole === 'leader') {
        myTeamLeaderAnyMode = r;
        if (isTeamModeRider) myTeamLeader = r;
      }
      if (!focusedUserTeammate && r.isPlayer && !r.hasFinished) {
        focusedUserTeammate = r;
      }
      if (!protectedLeaderEarly) {
        if (rider.stageJob === 'protect-leader' && r.teamRole === 'leader') protectedLeaderEarly = r;
        else if (rider.stageJob === 'protect-secondary' && r.teamRole === 'secondary-leader') protectedLeaderEarly = r;
        else if (rider.stageJob === 'protect-third' && r.teamRole === 'third-leader') protectedLeaderEarly = r;
      }
      if (r.id !== rider.id) {
        if (r.targetRole === 'bridge' || r.targetRole === 'follow-attack') teammateChasingAnyState = true;
        if (isTeamModeRider && !r.hasFinished) {
          if (r.targetRole === 'attack') teammateAttackingAnywhere = true;
          if (r.targetRole === 'bridge' || r.targetRole === 'follow-attack') teammateChasingAnywhere = true;
          if (!teammateInFrontGroup && myGroupIdxGlobal > 0) {
            const gIdx = lookup.groupIdxByRiderId.get(r.id) ?? -1;
            if (gIdx !== -1 && gIdx < myGroupIdxGlobal) {
              teammateInFrontGroup = true;
            }
          }
        }
      }
    }
  }

  const leaderGroupIdxGlobal = myTeamLeader ? (lookup.groupIdxByRiderId.get(myTeamLeader.id) ?? -1) : -1;

  let hasTop10RiderAhead = false;
  let hasLargePackAhead = false;
  if (myGroupIdxGlobal > 0) {
    for (let gIdx = 0; gIdx < myGroupIdxGlobal; gIdx++) {
      const gRiders = lookup.groupRidersByIdx[gIdx];
      if (groups[gIdx].riderIds.length > 6) hasLargePackAhead = true;
      if (!hasTop10RiderAhead) {
        for (let k = 0; k < gRiders.length; k++) {
          const m = gRiders[k];
          if (!m.hasFinished && isTopTenRatedInField(m, allRiders)) {
            hasTop10RiderAhead = true;
            break;
          }
        }
      }
    }
  }

  const isFirstQuarterTeamCalmBreak =
    isTeamFirstQuarterRestricted &&
    myGroupIdxGlobal > 0 &&
    !hasTop10RiderAhead &&
    !hasLargePackAhead;

  const isLeaderBehindFront = Boolean(
    myTeamLeader &&
    leaderGroupIdxGlobal > 0 &&
    !myTeamLeader.hasFinished
  );
  // In Team Race, teammates stay back when a member is attacking/ahead until final 20% or if leader is behind
  const routeBanners = upcomingBanners ?? activeRoute?.banners ?? [];
  const stageProfile = analyzeStageProfile(activeRoute, routeBanners);
  const groupImmediatelyAhead = myGroupIdxGlobal > 0 ? groups[myGroupIdxGlobal - 1] : undefined;
  const group0Riders = groups.length > 0 ? lookup.groupRidersByIdx[0] : [];
  const groupAheadIsTeammateBreak = Boolean(
    isTeamModeRider &&
    myTeamName &&
    myGroupIdxGlobal > 0 &&
    groups[0] &&
    groups[0].riderIds.length <= 4 &&
    groups[0].leadDistance - (myGroup?.leadDistance ?? rider.distance) > 15 &&
    group0Riders.some((m) => m.id !== rider.id && m.team === myTeamName)
  );
  const hasRemainingSprintJob =
    rider.stageJob === 'earn-sprint-points' &&
    ((stageProfile.lastSprintKm !== null && distanceKm <= stageProfile.lastSprintKm + 0.15) || distToGoMeters <= 10000);
  const hasRemainingKomJob =
    rider.stageJob === 'earn-kom-points' &&
    stageProfile.lastKomKm !== null &&
    distanceKm <= stageProfile.lastKomKm + 0.15;
  const groupAheadRiders = myGroupIdxGlobal > 0 ? lookup.groupRidersByIdx[myGroupIdxGlobal - 1] : [];
  const hasMarkedRivalInGroupAhead = Boolean(
    groupImmediatelyAhead &&
    (rider.stageJob === 'protect-gc' ||
      rider.stageJob === 'protect-sprint' ||
      rider.stageJob === 'protect-kom' ||
      rider.stageJob === 'mark-gc' ||
      rider.stageJob === 'mark-kom') &&
    groupAheadRiders.some(
      (o) => isMarkedRivalForJob(rider, o) && (!isTeamFirstQuarterRestricted || isTopTenRatedInField(o, allRiders))
    )
  );
  const hasStageJobPackBridgeNeed = Boolean(
    !groupAheadIsTeammateBreak &&
    !isFirstQuarterTeamCalmBreak &&
    (hasRemainingSprintJob ||
      hasRemainingKomJob ||
      hasMarkedRivalInGroupAhead ||
      rider.stageJob === 'protect-gc' ||
      rider.stageJob === 'protect-sprint' ||
      rider.stageJob === 'protect-kom' ||
      rider.stageJob === 'gain-gc' ||
      (rider.stageJob === 'win-stage' && (raceProgress >= 0.72 || distToGoMeters <= 10000)))
  );
  const allowTeamBridge =
    raceProgress >= 0.80 ||
    (distToGoMeters <= 10000 && !groupAheadIsTeammateBreak) ||
    isLeaderBehindFront ||
    hasStageJobPackBridgeNeed;

  const focusedGroupIdxGlobal = focusedUserTeammate
    ? (lookup.groupIdxByRiderId.get(focusedUserTeammate.id) ?? -1)
    : -1;
  const inGroupPullOrder = Boolean(
    playerTeamOrder === 'chase' &&
    focusedUserTeammate &&
    focusedGroupIdxGlobal !== -1 &&
    focusedGroupIdxGlobal === myGroupIdxGlobal
  );
  const isLateRaceWindow = isLateRaceLeaderDeferenceWindow(raceProgress, distToGoMeters);
  const isGroup2BehindGroup1Leader = isGroup2DomestiqueBehindGroup1Leader(
    rider,
    allRiders,
    groups,
    myGroupIdxGlobal,
    lookup
  );
  const sameGroupLeaderToDeferTo = findActiveSameGroupLeaderToDeferTo(
    rider,
    myGroupRidersEarly,
    allRiders,
    protectedLeaderEarly,
    distToGoMeters
  );

  const playerOrderedNonChase =
    isTeamModeRider &&
    rider.teamRole === 'domestique' &&
    Boolean(focusedUserTeammate) &&
    playerTeamOrder &&
    (playerTeamOrder !== 'chase' || inGroupPullOrder);

  const isProtectorAheadOfTarget = shouldProtectorDropBack(
    rider,
    protectedLeaderEarly,
    lookup,
    groups,
    myGroupIdxGlobal,
    isSoloNow,
    distToGoMeters
  );

  // Preempt long-range bridge / follow-attack lock if approaching an intermediate Sprint or KOM banner
  // that still has unclaimed points places, so Sprint/KOM job riders contest the line (stage races only).
  const isSprintJobForChase =
    !rider.isOneDayRace &&
    (rider.stageJob === 'earn-sprint-points' ||
      rider.stageJob === 'protect-sprint' ||
      ((!rider.stageJob || rider.stageJob === 'breakaway') && rider.teamTarget === 'sprint'));
  const isKomJobForChase =
    !rider.isOneDayRace &&
    (rider.stageJob === 'earn-kom-points' ||
      rider.stageJob === 'protect-kom' ||
      ((!rider.stageJob || rider.stageJob === 'breakaway') && rider.teamTarget === 'kom'));

  if (isSprintJobForChase || isKomJobForChase) {
    const nextSprintNear = isSprintJobForChase
      ? routeBanners.find((b) => b.type === 'sprint' && b.distanceKm * 1000 > rider.distance)
      : undefined;
    const nextKomNear = isKomJobForChase
      ? routeBanners.find((b) => b.type === 'kom' && b.distanceKm * 1000 > rider.distance)
      : undefined;

    const distSprintNear = nextSprintNear ? nextSprintNear.distanceKm * 1000 - rider.distance : Infinity;
    const distKomNear = nextKomNear ? nextKomNear.distanceKm * 1000 - rider.distance : Infinity;

    const sprintPointsRemain =
      nextSprintNear && distSprintNear <= 720
        ? getRemainingBannerPointsPlaces(nextSprintNear, allRiders) > 0
        : false;
    const komPointsRemain =
      nextKomNear && distKomNear <= 950
        ? getRemainingBannerPointsPlaces(nextKomNear, allRiders) > 0
        : false;

    if (sprintPointsRemain || komPointsRemain) {
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 3.0;
      if (rider.targetRole === 'bridge' || rider.targetRole === 'follow-attack') {
        rider.targetRole = 'draft';
      }
    }
  }

  const isSprinterPhenotype = rider.archetype === 'sprinter' || hasPhenotype(rider, 'sprinter');
  const isUnder200mContesting = isUnder200mContestingBannerOrFinish(
    rider,
    distToGoMeters,
    routeBanners,
    allRiders,
    isSprinterPhenotype
  );

  // Active FOLLOW-ATTACK persistence:
  // Rider tries to catch and get into the wheel/group of the attacker using variable high wattage,
  // slows down to draft in the wheel on catch, and then chooses 1 of 3 options:
  //   1. Sit in and draft ('draft')
  //   2. Rotate and pull ('pull')
  //   3. Attack ('attack') — ONLY allowed if W' >= 50% OR < 200m to finish / Sprint / KOM banner needing to sprint
  // Note: Late-race Group 2 domestiques marking rival counter-attacks behind their Group 1 leader
  // remain allowed to follow the rival wheel even under player 'sit-in'/'work', and strictly sit in
  // (never pull or counter-attack) on catch. Inside the final 1.2km with their own leader in the
  // same group, domestiques never sprint or attack past their leader.
  const canPersistFollowAttack =
    rider.targetRole === 'follow-attack' &&
    (!playerOrderedNonChase || isGroup2BehindGroup1Leader) &&
    !isProtectorAheadOfTarget &&
    !(sameGroupLeaderToDeferTo && distToGoMeters <= 420);

  if (canPersistFollowAttack) {
    if ((wPrimeRatio < 0.18 || rider.isBonked) && !(distToGoMeters <= 200 && !rider.isBonked)) {
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 8.0;
      rider.attackReactionTargetId = undefined;
      rider.followTargetId = null;
      if (isSoloNow) {
        return {
          targetPower: Math.round(rider.criticalPower * 0.75),
          posture: 'hoods',
          role: 'recover',
          triggerEmoji: '💧',
          speech: "Backing off from following the move!",
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '💧',
        speech: "Backing off from following the move!",
      };
    }

    if (
      !rider.isBonked &&
      isUnder200mContesting &&
      wPrimeRatio >= 0.08 &&
      !(sameGroupLeaderToDeferTo && distToGoMeters <= 1200) &&
      !isGroup2BehindGroup1Leader
    ) {
      const under200mBanner =
        distToGoMeters > 200
          ? findUnder200mContestedBanner(rider, routeBanners, allRiders, isSprinterPhenotype)
          : undefined;
      if (under200mBanner) {
        startBannerContestSprint(rider, under200mBanner);
      } else {
        clearBannerContestSprint(rider);
      }
      rider.attackReactionTargetId = undefined;
      rider.followTargetId = null;
      rider.chaseCommitTimer = 0;
      rider.attackCooldown = 30.0;
      rider.attackCommitTimer = 4.0;
      return {
        targetPower: calculateSprintPower(
          rider,
          distToGoMeters <= 1200 ? { distToGoMeters, drainMultiplier: aiDrainMultiplier } : undefined
        ),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'FULL SPRINT!',
      };
    }

    const followTargetId = rider.attackReactionTargetId || rider.followTargetId || undefined;
    const targetAttacker = followTargetId ? lookup.riderById.get(followTargetId) : undefined;
    const targetGapMeters = targetAttacker ? targetAttacker.distance - rider.distance : 0;
    const targetGroupIdx = targetAttacker ? lookup.groupIdxByRiderId.get(targetAttacker.id) : undefined;
    const caughtAttacker =
      !targetAttacker ||
      targetAttacker.hasFinished ||
      targetAttacker.isBonked ||
      isRiderRotatingOff(targetAttacker) ||
      targetAttacker.targetRole === 'recover' ||
      targetGapMeters <= 3.6 ||
      (myGroup !== undefined &&
        targetGroupIdx === myGroupIdxGlobal &&
        targetAttacker.targetRole !== 'attack' &&
        targetGapMeters <= 8.5) ||
      targetGapMeters > 140;

    if (!caughtAttacker && targetAttacker && ((rider.chaseCommitTimer ?? 0) > 0 || targetGapMeters <= 60)) {
      const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
      return {
        targetPower: followEval.calculatedWatts,
        posture:
          followEval.calculatedWatts > rider.criticalPower * 1.55
            ? 'standing'
            : followEval.calculatedWatts < rider.criticalPower * 0.90
              ? 'hoods'
              : 'drops',
        role: 'follow-attack',
        triggerEmoji: '⚡',
      };
    }

    // Caught the attacker (or attack stalled): slow cleanly into the wheel, then pick 1 of 3 choices
    rider.attackReactionTargetId = undefined;
    rider.followTargetId = null;
    rider.chaseCommitTimer = 0;
    rider.chaseCooldown = 8.0;

    // Group 2 wheel-marking discipline: when a domestique's leader is ahead in Group 1,
    // strictly sit on the rival's wheel after catching — never pull and never counter-attack!
    if (isGroup2BehindGroup1Leader) {
      rider.roleCooldown = 10.0;
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '🎯',
        speech: 'Marking the wheel — sitting in!',
      };
    }

    const deferToLeaderInFinale = Boolean(sameGroupLeaderToDeferTo && distToGoMeters <= 1200);
    const canChooseAttack =
      !deferToLeaderInFinale &&
      !rider.isBonked &&
      !isTeamFirstQuarterRestricted &&
      (!rider.attackCooldown || rider.attackCooldown <= 0) &&
      (wPrimeRatio >= 0.50 || isUnder200mContesting);

    if (canChooseAttack) {
      if (isUnder200mContesting) {
        const under200mBanner =
          distToGoMeters > 200
            ? findUnder200mContestedBanner(rider, routeBanners, allRiders, isSprinterPhenotype)
            : undefined;
        if (under200mBanner) {
          startBannerContestSprint(rider, under200mBanner);
        } else {
          clearBannerContestSprint(rider);
        }
        rider.attackCooldown = 30.0;
        rider.attackCommitTimer = 4.0;
        return {
          targetPower: calculateSprintPower(
            rider,
            distToGoMeters <= 1200 ? { distToGoMeters, drainMultiplier: aiDrainMultiplier } : undefined
          ),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'FULL SPRINT!',
        };
      }
      const wantsCounter =
        wPrimeRatio >= 0.62 &&
        (rider.archetype === 'puncheur' ||
          rider.archetype === 'climber' ||
          rider.stageJob === 'win-stage' ||
          rider.stageJob === 'gain-gc' ||
          Boolean(rider.isRival)) &&
        Math.random() < 0.22;
      if (wantsCounter) {
        rider.attackCooldown = 45.0;
        rider.attackCommitTimer = 5.0;
        return {
          targetPower: computeAttackLaunchWatts(rider),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Counter-attacking off the wheel!',
        };
      }
    }

    const isLargePackPostCatch = myGroup ? (lookup.isTeamPelotonByIdx[myGroupIdxGlobal] ?? false) : false;
    const isSmallFrontGroupPostCatch = myGroupIdxGlobal === 0 && (!myGroup || myGroup.riderIds.length <= 6);
    const wantsPullPostCatch =
      !deferToLeaderInFinale &&
      !rider.isBonked &&
      ((isSmallFrontGroupPostCatch &&
        ((rider.stageJob === 'breakaway' && wPrimeRatio >= 0.25) ||
          (rider.archetype !== 'wheelsucker' && !isSprinterPhenotype && wPrimeRatio >= 0.42))) ||
        (isLargePackPostCatch &&
          getDesignatedControllingPacerIdsForGroup(myGroup!, allRiders, groups).has(rider.id) &&
          wPrimeRatio >= 0.38));

    if (wantsPullPostCatch) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
        role: 'pull',
        triggerEmoji: '🎯',
        speech: 'In the wheel — sharing the pace!',
      };
    }

    rider.roleCooldown = 12.0;
    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    return {
      targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.92)),
      posture: 'hoods',
      role: 'draft',
      triggerEmoji: '🎯',
      speech: 'In the wheel — sitting in!',
    };
  }

  // Active BRIDGE persistence (renamed from chase): uses bridge power target, then switches to 1 (draft) or 2 (pull)
  // when catching the next group or running out of W'.
  if (rider.targetRole === 'bridge' && !playerOrderedNonChase && !isProtectorAheadOfTarget && distanceKm < totalDistanceKm - 0.5) {
    // Condition 1: W' balance depleted below 20% or bonked -> abort bridge immediately
    if (wPrimeRatio < 0.20 || rider.isBonked) {
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 8.0;
      if (isSoloNow) {
        return {
          targetPower: Math.round(rider.criticalPower * 0.75),
          posture: 'hoods',
          role: 'recover',
          triggerEmoji: '💧',
          speech: "Can't hold this bridge pace!",
        };
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.90)),
        posture: 'hoods',
        role: 'draft',
        triggerEmoji: '💧',
        speech: "Can't hold this bridge pace!",
      };
    }

    const myGroupIdxNow = myGroupIdxGlobal;
    const aheadGroup = myGroupIdxNow > 0 ? groups[myGroupIdxNow - 1] : undefined;
    const aheadGroupMemberSet = myGroupIdxNow > 0 ? lookup.groupMemberSetByIdx[myGroupIdxNow - 1] : undefined;
    const myGroupMemberSet = myGroup ? lookup.groupMemberSetByIdx[myGroupIdxNow] : undefined;
    const aheadGroupRiders = aheadGroup
      ? lookup.groupRidersByIdx[myGroupIdxNow - 1].filter((r) => !r.hasFinished)
      : [];
    const healthyAheadGroupRiders = aheadGroupRiders.filter(
      (r) => !r.isBonked && r.targetRole !== 'recover' && r.pacelinePhase !== 'rotating-off'
    );
    const refAheadGroupRiders = healthyAheadGroupRiders.length > 0 ? healthyAheadGroupRiders : aheadGroupRiders;
    let aheadGroupTailDist = aheadGroup?.leadDistance ?? rider.distance;
    if (refAheadGroupRiders.length > 0) {
      aheadGroupTailDist = refAheadGroupRiders[0].distance;
      for (let k = 1; k < refAheadGroupRiders.length; k++) {
        if (refAheadGroupRiders[k].distance < aheadGroupTailDist) {
          aheadGroupTailDist = refAheadGroupRiders[k].distance;
        }
      }
    }
    const gapToGroupAheadTail = aheadGroup ? aheadGroupTailDist - rider.distance : 0;
    const isBehindGroupAhead = Boolean(aheadGroup && gapToGroupAheadTail > 4.0);

    let closestNonChasingAheadInGroup: RiderState | undefined;
    if (myGroup) {
      const curGrpRiders = lookup.groupRidersByIdx[myGroupIdxNow];
      for (let k = 0; k < curGrpRiders.length; k++) {
        const r = curGrpRiders[k];
        if (
          r.id !== rider.id &&
          r.distance > rider.distance &&
          r.targetRole !== 'bridge' &&
          r.targetRole !== 'follow-attack' &&
          r.targetRole !== 'recover' &&
          !r.isBonked &&
          (!closestNonChasingAheadInGroup || r.distance < closestNonChasingAheadInGroup.distance)
        ) {
          closestNonChasingAheadInGroup = r;
        }
      }
    }
    const tailGapInGroup = closestNonChasingAheadInGroup
      ? closestNonChasingAheadInGroup.distance - rider.distance
      : 0;
    const groupCruiseSpeed = myGroup?.avgSpeed ?? closestNonChasingAheadInGroup?.speed ?? rider.speed;
    const excessOverGroup = rider.speed - groupCruiseSpeed;
    const stillBridgingTailInsideGroup = Boolean(
      closestNonChasingAheadInGroup &&
        (tailGapInGroup > 7.5 || (tailGapInGroup > 5.0 && excessOverGroup > 0.55))
    );

    if (isFirstQuarterTeamCalmBreak) {
      rider.chaseCommitTimer = 0;
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // Opponents ahead who genuinely keep a bridge alive: active attackers, or solo/separate breakaway riders ahead
    // (once within 8.5m of the target group's tail, non-attacking members inside that group are already caught).
    const activeTargetsAhead = allRiders.filter((r) => {
      if (r.id === rider.id || r.distance <= rider.distance) return false;
      if (r.team && r.team === rider.team) return false;
      const inCurrentGroup = myGroupMemberSet ? myGroupMemberSet.has(r.id) : false;
      const isAlreadyCaughtPackMember = Boolean(
        aheadGroupMemberSet && aheadGroupMemberSet.has(r.id) && gapToGroupAheadTail <= 8.5
      );
      const isActivelyAttacking =
        r.targetRole === 'attack' ||
        (r.targetRole !== 'draft' && r.targetRole !== 'pull' && r.power > r.criticalPower * 1.40);
      const isThreat =
        rider.raceMode === 'team' && rider.teamRole === 'domestique' && !isTeamFirstQuarterRestricted
          ? true
          : isDangerousAttacker(r, raceProgress, allRiders);
      return isThreat && (isActivelyAttacking || (!inCurrentGroup && !isAlreadyCaughtPackMember && r.distance - rider.distance <= 100));
    });

    const isGoalReached = !isBehindGroupAhead && !stillBridgingTailInsideGroup && activeTargetsAhead.length === 0;

    if (isGoalReached) {
      // Group ahead's tail caught -> switch cleanly to 1 (draft) or 2 (pull)!
      rider.chaseCommitTimer = 0;
      rider.chaseCooldown = 8.0;
      rider.roleCooldown = 18.0;
      const shouldRotateOnCatch =
        !rider.isBonked &&
        ((rider.stageJob === 'breakaway' && myGroupIdxGlobal === 0 && (!myGroup || myGroup.riderIds.length <= 6) && wPrimeRatio >= 0.25) ||
          (myGroup &&
            myGroup.riderIds.length >= 3 &&
            myGroup.riderIds.length <= 6 &&
            !isSprinterPhenotype &&
            rider.archetype !== 'wheelsucker' &&
            !isLeaderTeamRole(rider.teamRole) &&
            wPrimeRatio >= 0.45));

      if (shouldRotateOnCatch) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🎯',
          speech: 'Caught them!',
        };
      }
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
        role: 'bridge',
        triggerEmoji: '🎯',
      };
    }

    const stillCommitted = (rider.chaseCommitTimer ?? 0) > 0;
    if (stillCommitted || isBehindGroupAhead || activeTargetsAhead.length > 0) {
      const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
      return {
        targetPower: bridgeEval.calculatedWatts,
        posture: bridgeEval.calculatedWatts < rider.criticalPower * 0.90 ? 'hoods' : 'drops',
        role: 'bridge',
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

  // 1. Steep Descent: Realistic Aero-Tuck / Super-Tuck Wheel-Holding
  // Avoid capping lighter climbers to a fixed 180W when they need to pedal to hold a heavier group's wheel.
  const localGrad = Number.isFinite(rider.currentGradient) ? rider.currentGradient : sector.avgGradient;
  const isExtremeDescent =
    sector.avgGradient < -0.045 || sector.id === 's4' || (localGrad < -0.045 && rider.speed > 13.0);
  if (isExtremeDescent) {
    const myGroupRiders = myGroup ? lookup.groupRidersByIdx[myGroupIdxGlobal] ?? [] : [];
    let aheadInGroup: RiderState | null = null;
    let aheadInGroupGap = Infinity;
    let groupSpeedSum = 0;
    let groupActiveCount = 0;
    for (let i = 0; i < myGroupRiders.length; i++) {
      const m = myGroupRiders[i];
      if (m.hasFinished) continue;
      groupSpeedSum += m.speed;
      groupActiveCount++;
      if (m.id === rider.id) continue;
      const g = m.distance - rider.distance;
      if (g > 0.4 && g < aheadInGroupGap) {
        aheadInGroupGap = g;
        aheadInGroup = m;
      }
    }
    const groupAvgSpeed = groupActiveCount > 0 ? groupSpeedSum / groupActiveCount : rider.speed;

    // Check if just gapped off the tail of a faster group ahead (within 65m) on the descent
    let groupAheadTail: RiderState | null = null;
    let groupAheadGap = Infinity;
    if (!aheadInGroup && myGroupIdxGlobal > 0 && !rider.isBonked && wPrimeRatio > 0.14) {
      const prevGrpRiders = lookup.groupRidersByIdx[myGroupIdxGlobal - 1] ?? [];
      for (let i = 0; i < prevGrpRiders.length; i++) {
        const m = prevGrpRiders[i];
        if (m.hasFinished) continue;
        const g = m.distance - rider.distance;
        if (g > 1.0 && g < groupAheadGap) {
          groupAheadGap = g;
          groupAheadTail = m;
        }
      }
    }

    if (aheadInGroup) {
      // Sitting in a descending group: compute exact aero-tuck watts needed to stay glued to the wheel.
      // Heavier riders coast at 0W in super-tuck; lighter climbers smoothly spin in aero-tuck/drops to hold the group.
      const follow = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed,
        leaderSpeedMps: aheadInGroup.speed,
        leaderAvgSpeedMps: groupAvgSpeed,
        groupAvgSpeedMps: groupAvgSpeed,
        isPackDraftMode: myGroupRiders.length >= 4,
        gapMeters: aheadInGroupGap,
        targetGapMeters: BIKE_LENGTH + 0.85,
        totalMassKg: rider.weightKg + rider.bikeWeightKg,
        gradient: localGrad,
        cdaBase: rider.cdaBase || 0.30,
        draftReduction: rider.draftBenefit,
        posture: 'aero-tuck',
        criticalPower: rider.criticalPower,
        wPrimeBal: rider.wPrimeBal,
        isBonked: rider.isBonked,
      });
      const maxHoldWatts = Math.round(
        rider.criticalPower * (wPrimeRatio > 0.25 ? 1.15 : 0.96)
      );
      targetPower = Math.max(0, Math.min(maxHoldWatts, follow.targetWatts));
      if (targetPower <= 12) {
        posture = 'super-tuck';
        role = 'super-tuck';
      } else if (targetPower <= rider.criticalPower * 0.88 && aheadInGroupGap <= 5.5) {
        posture = 'aero-tuck';
        role = 'draft';
      } else {
        posture = 'drops';
        role = 'draft';
      }
      return { targetPower, posture, role };
    }

    if (groupAheadTail && groupAheadGap <= 65) {
      // Briefly gapped on a descent: fight back onto the slipstream instead of surrendering at 180W
      const bridgeFollow = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed,
        leaderSpeedMps: groupAheadTail.speed,
        leaderAvgSpeedMps: groupAheadTail.speed,
        gapMeters: groupAheadGap,
        targetGapMeters: BIKE_LENGTH + 0.8,
        totalMassKg: rider.weightKg + rider.bikeWeightKg,
        gradient: localGrad,
        cdaBase: rider.cdaBase || 0.30,
        draftReduction: rider.draftBenefit,
        posture: 'aero-tuck',
        criticalPower: rider.criticalPower,
        wPrimeBal: rider.wPrimeBal,
        isBonked: rider.isBonked,
      });
      const maxBridgeWatts = Math.round(
        rider.criticalPower * (wPrimeRatio > 0.28 ? 1.14 : 0.95)
      );
      targetPower = Math.max(0, Math.min(maxBridgeWatts, bridgeFollow.targetWatts));
      posture = targetPower <= 12 ? 'super-tuck' : targetPower <= rider.criticalPower * 0.88 ? 'aero-tuck' : 'drops';
      role = targetPower <= 12 ? 'super-tuck' : 'bridge';
      return { targetPower, posture, role };
    }

    // Front of group or solo leader on a steep descent: super-tuck with realistic 54x11 high-speed spin-out
    const spinOutScale =
      rider.speed <= 17.5 ? 1.0 : Math.max(0, 1 - (rider.speed - 17.5) / 3.2);
    posture = 'super-tuck';
    targetPower = Math.round(Math.min(155, rider.criticalPower * 0.44) * spinOutScale);
    role = 'super-tuck';
    return { targetPower, posture, role };
  }

  // 1b. Late Solo Leader / Late Attack W'-Draining Finish Push (Final 5 km or Final 15% of course)
  // Continuously meters remaining W' down to the 2%–5% reserve target right at the finish line
  // instead of settling into passive 1.03x CP breakaway tempo.
  const isSoloProtectorMustDropBack = Boolean(
    protectedLeaderEarly &&
      shouldProtectorDropBack(
        rider,
        protectedLeaderEarly,
        lookup,
        groups,
        myGroupIdxGlobal,
        isSolo,
        distToGoMeters
      )
  );
  if (isSoloOffFrontLate && !isSoloProtectorMustDropBack) {
    const riderTotalMassKg =
      rider.weightKg !== undefined ? rider.weightKg + (rider.bikeWeightKg ?? 8) : undefined;
    const soloLaunchDistMeters = computeDynamicSprintLaunchDistance({
      speedMps: rider.speed || 0,
      gradient: rider.currentGradient || 0,
      criticalPower: rider.criticalPower,
      maxSprintPower: rider.maxSprintPower,
      wPrimeBal: rider.wPrimeBal,
      wPrimeMax: rider.wPrimeMax || 20000,
      totalMassKg: riderTotalMassKg,
      cdaBase: rider.cdaBase,
      drainMultiplier: aiDrainMultiplier,
    });

    if (distToGoMeters <= soloLaunchDistMeters) {
      rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 25.0);
      return {
        targetPower: calculateSprintPower(rider, {
          distToGoMeters,
          drainMultiplier: aiDrainMultiplier,
        }),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'FULL SPRINT!',
      };
    }

    const soloBudgetWatts = computeFinishLineWPrimeBudgetPower({
      distToGoMeters,
      speedMps: rider.speed || 0,
      gradient: rider.currentGradient || 0,
      criticalPower: rider.criticalPower,
      maxSprintPower: rider.maxSprintPower,
      wPrimeBal: rider.wPrimeBal,
      wPrimeMax: rider.wPrimeMax || 20000,
      totalMassKg: riderTotalMassKg,
      cdaBase: rider.cdaBase,
      drainMultiplier: aiDrainMultiplier,
      mode: 'solo',
    });

    if (rider.targetRole === 'attack' && gapOffFront < 25.0 && wPrimeRatio > 0.15) {
      const surgeFloor = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.32));
      return {
        targetPower: Math.max(soloBudgetWatts, surgeFloor),
        posture: (rider.currentGradient || 0) > 0.06 ? 'standing' : 'drops',
        role: 'attack',
        triggerEmoji: '⚡',
      };
    }

    const isSteepHardClimb = (rider.currentGradient || 0) > 0.075 && soloBudgetWatts >= rider.criticalPower * 1.25;
    return {
      targetPower: soloBudgetWatts,
      posture: isSteepHardClimb ? 'standing' : 'drops',
      role: distToGoMeters <= 1200 && soloBudgetWatts >= rider.criticalPower * 1.35 ? 'attack' : 'pull',
      triggerEmoji: '🔥',
    };
  }

  // 2. Final Kilometer & Dynamic W'-Based Sprint Finish
  const isLeadoutOrRouleur =
    hasPhenotype(rider, 'lead-out') ||
    hasPhenotype(rider, 'rouleur') ||
    hasPhenotype(rider, 'time trialist') ||
    rider.archetype === 'rouleur';

  if (distToGoMeters <= 1200) {
    // Final-Kilometer Leader Deference (both player & AI teams):
    // When a domestique shares the final 1.2km with an active, un-bonked leader from their own team,
    // they may deliver a controlled lead-out (> 260m) or sit behind in draft, and MUST NEVER sprint
    // past or beat their own leader across the finish line.
    if (sameGroupLeaderToDeferTo) {
      const deferLeader = sameGroupLeaderToDeferTo;
      const gapAheadOfLeader = rider.distance - deferLeader.distance;
      const leaderSpeed = deferLeader.speed || rider.speed || 12;
      const speedDiff = (rider.speed || 0) - leaderSpeed;
      const leaderLaunchingSprint =
        deferLeader.targetRole === 'attack' ||
        deferLeader.power >= deferLeader.criticalPower * 1.35 ||
        (deferLeader.isPlayer && deferLeader.power >= deferLeader.criticalPower * 1.25);

      rider.sprintReactionDelay = undefined;
      rider.attackReactionDelay = undefined;

      const isUserSquadDom = Boolean(rider.isUserTeam || focusedUserTeammate);
      const isInFinalSprintYieldZone =
        distToGoMeters <= 260 ||
        (distToGoMeters <= 420 && leaderLaunchingSprint);

      if (!isInFinalSprintYieldZone) {
        if (
          isUserSquadDom &&
          (playerTeamOrder === 'chase' || playerTeamOrder === 'control' || playerTeamOrder === 'work') &&
          !rider.isBonked &&
          wPrimeRatio >= 0.18
        ) {
          // Fall through below the final-km sprint block so active player Lead Out / Pace train runs
          // cleanly until the final sprint yield zone without launching FULL SPRINT / Early flyer.
        } else if (
          !isUserSquadDom &&
          isLeadoutOrRouleur &&
          rider.stageJob !== 'protect-leader' &&
          rider.stageJob !== 'protect-secondary' &&
          rider.stageJob !== 'protect-third' &&
          !rider.isBonked &&
          wPrimeRatio >= 0.25 &&
          gapAheadOfLeader <= 4.0
        ) {
          // Controlled AI lead-out pull: hard pace regulated so leader stays in draft (never rides away solo)
          const leadOutCapWatts = Math.round(rider.criticalPower * (1.08 + 0.10 * wPrimeRatio));
          const targetLeadSpeed =
            gapAheadOfLeader > 2.8
              ? Math.max(4.0, leaderSpeed - 0.25)
              : gapAheadOfLeader > 1.8 && speedDiff > 0.35
                ? Math.max(4.0, leaderSpeed + 0.05)
                : null;
          if (targetLeadSpeed !== null) {
            const matchEval = calculateDraftFollowWattage({
              followerSpeedMps: rider.speed || targetLeadSpeed,
              leaderSpeedMps: targetLeadSpeed,
              gapMeters: BIKE_LENGTH + 0.6,
              targetGapMeters: BIKE_LENGTH + 0.6,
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
            return {
              targetPower: Math.min(
                leadOutCapWatts,
                Math.max(Math.round(rider.criticalPower * 0.55), matchEval.targetWatts)
              ),
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '💨',
            };
          }
          return {
            targetPower: leadOutCapWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '💨',
          };
        } else {
          // Sit behind leader in calm draft — never attack or launch Early flyer
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          if (gapAheadOfLeader > 0.8) {
            const easeTargetSpeed = Math.max(4.0, leaderSpeed - 0.5);
            const easeEval = calculateDraftFollowWattage({
              followerSpeedMps: rider.speed || easeTargetSpeed,
              leaderSpeedMps: easeTargetSpeed,
              gapMeters: BIKE_LENGTH + 0.8,
              targetGapMeters: BIKE_LENGTH + 0.8,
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
            const isDescent = (rider.currentGradient || 0) < -0.015;
            const yieldPower = isDescent
              ? 0
              : Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.72), easeEval.targetWatts);
            return {
              targetPower: Math.max(0, yieldPower),
              posture: 'hoods',
              role: 'draft',
            };
          }
          return {
            targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.94)),
            posture: 'hoods',
            role: 'draft',
          };
        }
      } else {
        // Inside final sprint yield zone (<= 260m or leader launching sprint inside 420m):
        // Peel off cleanly and NEVER sprint past or beat own leader!
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        const isDescent = (rider.currentGradient || 0) < -0.015;

        if (gapAheadOfLeader > -1.5) {
          if (gapAheadOfLeader > -0.5 && myGroupRidersEarly.length > 1) {
            rider.pacelineLaneTargetM = pickClearLaneOffset(
              rider,
              [1.28, -1.28, 1.72, -1.72],
              myGroupRidersEarly
            );
          }
          const yieldSpeedDrop = gapAheadOfLeader >= 0 ? 1.6 : 0.7;
          const targetYieldSpeed = Math.max(3.5, leaderSpeed - yieldSpeedDrop);
          const yieldEval = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed || targetYieldSpeed,
            leaderSpeedMps: targetYieldSpeed,
            gapMeters: BIKE_LENGTH + 0.8,
            targetGapMeters: BIKE_LENGTH + 0.8,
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
          const capRatio =
            gapAheadOfLeader >= 0
              ? (distToGoMeters <= 150 ? 0.32 : 0.50)
              : speedDiff > 0.15
                ? 0.58
                : 0.82;
          const capWatts = isDescent ? 0 : Math.round(rider.criticalPower * capRatio);
          const targetPower = isDescent
            ? 0
            : Math.max(0, Math.min(draftEval.calculatedWatts, yieldEval.targetWatts, capWatts));
          return {
            targetPower,
            posture: 'hoods',
            role: 'draft',
          };
        }

        const trailingCapRatio = speedDiff > 0.25 ? 0.68 : 0.90;
        const trailingWatts = isDescent
          ? Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.35))
          : Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * trailingCapRatio));
        return {
          targetPower: Math.max(0, trailingWatts),
          posture: 'hoods',
          role: 'draft',
        };
      }
    } else {
      // Dynamically time each rider's personal sprint launch distance from remaining W', live speed,
      // terrain gradient, rider mass/CdA, and difficulty W' drain multiplier so W' empties to 2%–5% right at the line.
      const sprintMassKg =
        rider.weightKg !== undefined ? rider.weightKg + (rider.bikeWeightKg ?? 8) : undefined;
      const launchDistMeters = computeDynamicSprintLaunchDistance({
        speedMps: rider.speed || 0,
        gradient: rider.currentGradient || 0,
        criticalPower: rider.criticalPower,
        maxSprintPower: rider.maxSprintPower,
        wPrimeBal: rider.wPrimeBal,
        wPrimeMax: rider.wPrimeMax || 20000,
        totalMassKg: sprintMassKg,
        cdaBase: rider.cdaBase,
        drainMultiplier: aiDrainMultiplier,
      });

      if (distToGoMeters <= launchDistMeters || (distToGoMeters <= 200 && rider.targetRole === 'attack')) {
        posture = 'standing';
        targetPower = calculateSprintPower(rider, {
          distToGoMeters,
          drainMultiplier: aiDrainMultiplier,
        });
        role = 'attack';
        rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 25.0);
        triggerEmoji = '⚡';
        speech = 'FULL SPRINT!';
        return { targetPower, posture, role, triggerEmoji, speech };
      }

      // If an early-sprint reaction timer is counting down:
      // - inside personal launch window (or under 200m) -> launch W'-budgeted full sprint;
      // - outside launch window -> enter follow-attack onto the attacking rider's wheel so the pack doesn't bonk early!
      if (distToGoMeters <= 600 && rider.sprintReactionDelay !== undefined) {
        rider.sprintReactionDelay -= dtSeconds;
        if (rider.sprintReactionDelay <= 0) {
          rider.sprintReactionDelay = undefined;
          if (distToGoMeters <= 200 || distToGoMeters <= launchDistMeters) {
            rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 25.0);
            return {
              targetPower: calculateSprintPower(rider, {
                distToGoMeters,
                drainMultiplier: aiDrainMultiplier,
              }),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '⚡',
              speech: 'Responding to the jump!',
            };
          }
          const sprintAttacker = allRiders
            .filter(
              (other) =>
                other.id !== rider.id &&
                !other.hasFinished &&
                other.distance > rider.distance &&
                other.distance - rider.distance <= 45 &&
                (other.targetRole === 'attack' || other.power >= other.criticalPower * 1.55)
            )
            .sort((a, b) => b.distance - a.distance)[0];
          if (sprintAttacker) {
            rider.attackReactionTargetId = sprintAttacker.id;
            rider.followTargetId = sprintAttacker.id;
            rider.chaseCommitTimer = 6.0;
            const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
            return {
              targetPower: followEval.calculatedWatts,
              posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
              role: 'follow-attack',
              triggerEmoji: '⚡',
              speech: 'Jumping onto the wheel!',
            };
          }
        }
      }

      // Within 600m: if another nearby rider (within 30m) launches a sprint, roll once to follow the wheel (1-2.5s delay)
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
        if (Math.random() < 0.55) {
          rider.sprintReactionDelay = 0.8 + Math.random() * 1.5;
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

      if (isLeadoutOrRouleur && wPrimeRatio >= 0.12) {
        // Lead-outs and rouleurs meter their remaining W' continuously to the finish line in aero drops
        const ttBudgetWatts = computeFinishLineWPrimeBudgetPower({
          distToGoMeters,
          speedMps: rider.speed || 0,
          gradient: rider.currentGradient || 0,
          criticalPower: rider.criticalPower,
          maxSprintPower: rider.maxSprintPower,
          wPrimeBal: rider.wPrimeBal,
          wPrimeMax: rider.wPrimeMax || 20000,
          drainMultiplier: aiDrainMultiplier,
          mode: 'solo',
        });
        return {
          targetPower: ttBudgetWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '💨',
        };
      }

      // Non-sprinters (GC / climbers / puncheurs) whose surplus W' exceeds what can be burned inside
      // the standing launch cap start metering their extra W' in a hard seated pull before launching.
      if (!isSprinterPhenotype && wPrimeRatio >= 0.35 && launchDistMeters >= 445) {
        const preSprintBudgetWatts = computeFinishLineWPrimeBudgetPower({
          distToGoMeters,
          speedMps: rider.speed || 0,
          gradient: rider.currentGradient || 0,
          criticalPower: rider.criticalPower,
          maxSprintPower: rider.maxSprintPower,
          wPrimeBal: rider.wPrimeBal,
          wPrimeMax: rider.wPrimeMax || 20000,
          drainMultiplier: aiDrainMultiplier,
          mode: 'solo',
        });
        if (preSprintBudgetWatts > rider.criticalPower * 1.12) {
          return {
            targetPower: preSprintBudgetWatts,
            posture: (rider.currentGradient || 0) > 0.06 ? 'standing' : 'drops',
            role: 'pull',
            triggerEmoji: '🔥',
          };
        }
      }

      // Non-sprinters (e.g. puncheurs/opportunists) may launch an early flyer from 350m-600m if >= 60% W' and off attack cooldown
      if (
        distToGoMeters <= 600 &&
        !someoneSprintingNearby &&
        (!rider.attackCooldown || rider.attackCooldown <= 0) &&
        wPrimeRatio >= 0.65 &&
        Math.random() < Math.min(0.15, 0.03 * dtSeconds)
      ) {
        rider.attackCooldown = 30.0;
        rider.attackCommitTimer = 4.0;
        return {
          targetPower: computeFinishLineWPrimeBudgetPower({
            distToGoMeters,
            speedMps: rider.speed || 0,
            gradient: rider.currentGradient || 0,
            criticalPower: rider.criticalPower,
            maxSprintPower: rider.maxSprintPower,
            wPrimeBal: rider.wPrimeBal,
            wPrimeMax: rider.wPrimeMax || 20000,
            drainMultiplier: aiDrainMultiplier,
            mode: 'sprint',
          }),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Early flyer!',
        };
      }
    }
  }

  // 2a. PROTECTOR SAFETY RULE (highest priority outside final 800m):
  // If assigned 'protect-leader', 'protect-secondary', or 'protect-third' and still ahead
  // of the front riders of the protected leader's group, drop back at Zone 1 (~60% CP) until
  // cleanly inside the pack behind — overrides Team Orders.
  const myTeamLeaderSafe = myTeamLeaderAnyMode;
  const protectedLeader = protectedLeaderEarly;
  const protectedGroupIdx = protectedLeader
    ? (lookup.groupIdxByRiderId.get(protectedLeader.id) ?? -1)
    : -1;

  if (
    protectedLeader &&
    shouldProtectorDropBack(
      rider,
      protectedLeader,
      lookup,
      groups,
      myGroupIdxGlobal,
      isSolo,
      distToGoMeters
    )
  ) {
    rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [1.22, 1.60, 0.85], allRiders);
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

  if (rider.targetRole === 'recover' && (rider.pacelineLaneTargetM ?? 0) >= 0.78) {
    if (canSafelyMergeToCenter(rider, allRiders)) {
      rider.pacelineLaneTargetM = 0.0;
    }
  }

  const hasLeaderStageJob =
    rider.stageJob === 'win-stage' ||
    rider.stageJob === 'protect-gc' ||
    rider.stageJob === 'gain-gc' ||
    rider.stageJob === 'earn-sprint-points' ||
    rider.stageJob === 'protect-sprint' ||
    rider.stageJob === 'earn-kom-points' ||
    rider.stageJob === 'protect-kom';

  // 2b. TEAM RACE MODE: Domestique AI (deferential to team leader & assigned stageJob)
  if (rider.raceMode === 'team' && rider.teamRole === 'domestique' && !hasLeaderStageJob && !isSolo && myGroup) {
    const myLeader = myTeamLeaderSafe;
    const leaderGroupIdx = leaderGroupIdxGlobal;
    const myGroupIdx = myGroupIdxGlobal;
    const myGroupRiders = lookup.groupRidersByIdx[myGroupIdx] ?? [];

    const opponentAttackerInGroup =
      !hasActiveGroupPassTracking
        ? myGroupRiders.find((other) => {
            if (other.team === rider.team || other.targetRole !== 'attack') return false;
            if (other.attackReactionTargetId || isNonBreakawayBannerContestSprint(other)) return false;
            if (isTeamFirstQuarterRestricted && !isTopTenRatedInField(other, allRiders)) return false;
            return true;
          })
        : undefined;
    const opponentAttackingInGroup = Boolean(opponentAttackerInGroup);
    const teammateChasing = teammateChasingAnyState;

    const focusedGroupIdx = focusedGroupIdxGlobal;
    const sharesGroupWithFocusedPlayer = Boolean(
      focusedUserTeammate && focusedGroupIdx !== -1 && myGroupIdx === focusedGroupIdx
    );

    const isLargePack = lookup.isTeamPelotonByIdx[myGroupIdx] ?? false;
    const pelotonChaseThreatDom =
      isLargePack && myGroupIdx > 0
        ? evaluateBreakawayThreatForGroup(groups[0], myGroup, allRiders, totalDistanceKm)
        : null;
    const isHighUrgencyPelotonChase = Boolean(
      pelotonChaseThreatDom &&
        pelotonChaseThreatDom.gapMeters > 18 &&
        (pelotonChaseThreatDom.chaseState === 'URGENT' || pelotonChaseThreatDom.chaseState === 'FULL_GAS')
    );
    const minCoalitionChaseWPrime = isHighUrgencyPelotonChase ? 0.10 : myGroupIdx > 0 ? 0.12 : 0.20;
    const controllingPacerIds = isLargePack
      ? getDesignatedControllingPacerIdsForGroup(myGroup, allRiders, groups, {
          allowUserTeamAutoCoalition,
        })
      : new Set<string>();
    const isDesignatedPacer = controllingPacerIds.has(rider.id);

    // Helper for positioning a protecting or cruising domestique directly on their leader's nose
    // (keeping the leader in their draft and smoothly lifting them up the pack when unhappy with position)
    // while modulating power smoothly without Z1 braking, shoulder swinging, or chasing late-race attacks.
    const computeProtectorEscortDecision = (
      targetLeader: RiderState,
      allowIdleShield: boolean = false
    ) => {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      const signedGap = rider.distance - targetLeader.distance;
      const groupAvgSpeed = myGroup.avgSpeed || targetLeader.speed || rider.speed;
      const isAtPackNose = rider.distance >= myGroup.leadDistance - 3.0;
      const targetLeaderPulling =
        targetLeader.targetRole === 'pull' ||
        (targetLeader.pacelinePhase === 'pulling' &&
          (!targetLeader.isPlayer || targetLeader.power >= targetLeader.criticalPower * 0.92));

      const leaderSurging =
        targetLeader.targetRole === 'attack' ||
        targetLeader.power > targetLeader.criticalPower * 1.25 ||
        (targetLeader.isPlayer &&
          targetLeader.power > targetLeader.criticalPower * 1.18 &&
          targetLeader.speed > groupAvgSpeed + 0.45);
      const releaseLeaderAttackLate = isLateRaceWindow && leaderSurging;

      const protectCfg = TEAM_TACTICS_CONFIG.protect;
      const roleCfg = PELOTON_POSITIONING_CONFIG.roleCruising;
      const rawNoseSlotIdx = getProtectorNoseSlotIndex(rider, targetLeader, myGroupRiders);
      const noseSlotIdx = rawNoseSlotIdx >= 0 ? rawNoseSlotIdx : allowIdleShield ? 0 : -1;
      const isActiveNoseProtector = Boolean(
        noseSlotIdx >= 0 && !releaseLeaderAttackLate && !targetLeaderPulling
      );

      if (isActiveNoseProtector) {
        const targetOffsetM =
          noseSlotIdx === 1 ? protectCfg.secondaryNoseOffsetM : protectCfg.primaryNoseOffsetM;
        const maxHoldBandM =
          noseSlotIdx === 1 ? protectCfg.secondaryNoseHoldBandMaxM : protectCfg.noseHoldBandMaxM;
        const seatedOnNose = isProtectorSeatedOnLeaderNose(rider, targetLeader, noseSlotIdx);
        rider.isHoldingLeaderNose = seatedOnNose;

        // Pillar 8: Check if our leader is unhappy with current pack position and needs a smooth tow up
        const leaderPosEval = !targetLeader.isPlayer
          ? evaluateLeaderCruisingPosition(
              targetLeader,
              myGroupRiders,
              targetLeader.positioningUrgency ?? 0
            )
          : null;
        const leaderWantsMoveUp = !targetLeader.isPlayer
          ? Boolean(leaderPosEval?.wantsMoveUp)
          : Boolean(targetLeader.cruisingMoveUpActive);
        const canEscortLift =
          seatedOnNose &&
          leaderWantsMoveUp &&
          wPrimeRatio >= 0.40 &&
          !isAtPackNose &&
          !rider.isBonked &&
          myGroupRiders.length >= roleCfg.minPackSizeForPositioning;

        const leaderLane = targetLeader.pacelineLaneTargetM ?? targetLeader.lane3dM ?? 0.0;
        if (canEscortLift) {
          rider.isMovingUp = true;
          // Guide leader smoothly up the open left move-up edge rather than plowing through pack center
          rider.pacelineLaneTargetM = pickClearLaneOffset(
            rider,
            [-1.35, -1.05, -0.75, 1.15],
            myGroupRiders
          );
        } else if (seatedOnNose) {
          rider.isMovingUp = false;
          if (targetLeader.tetheredTeammateId === rider.id) {
            // Coupled Lateral Drift Guard: when the human player is actively tethered to this
            // seated protector, gently anchor the protector toward the pack's optimal draft/racing
            // line rather than mirroring leaderLane 1:1, preventing slow mutual sideways drift
            // after minor Pass 3 bumps.
            let packLaneSum = 0;
            let packLaneCount = 0;
            for (let k = 0; k < myGroupRiders.length; k++) {
              const m = myGroupRiders[k];
              if (m.id === rider.id || m.id === targetLeader.id || m.hasFinished) continue;
              const dzM = m.distance - rider.distance;
              if (dzM >= -1.0 && dzM <= 8.0) {
                packLaneSum += m.lane3dM ?? 0;
                packLaneCount++;
              }
            }
            const optimalPackLine = packLaneCount > 0 ? packLaneSum / packLaneCount : 0.0;
            const currentProtectorLane = rider.lane3dM ?? 0.0;
            rider.pacelineLaneTargetM =
              optimalPackLine * 0.65 + currentProtectorLane * 0.20 + leaderLane * 0.15;
          } else {
            // Seated cleanly inside the nose band: mirror leader lane so leader sits squarely in our draft
            rider.pacelineLaneTargetM = leaderLane;
          }
        } else {
          rider.isMovingUp = false;
          // Moving up from behind or easing back from too far ahead: use a clear escort lane so we never brake trailing wheels
          rider.pacelineLaneTargetM = pickClearLaneOffset(
            rider,
            [-0.55, 0.55, -0.95],
            myGroupRiders
          );
        }

        const targetDist = targetLeader.distance + targetOffsetM;
        const posErrM = targetDist - rider.distance;
        const leaderSpeed = targetLeader.speed || groupAvgSpeed;
        const maxNoseSpeed = isAtPackNose
          ? groupAvgSpeed + 0.20
          : canEscortLift
          ? groupAvgSpeed + roleCfg.domestiqueLiftSpeedBonusMps
          : seatedOnNose
          ? groupAvgSpeed + 0.55
          : groupAvgSpeed + 0.85;
        const minNoseSpeed = Math.max(
          4.0,
          groupAvgSpeed - (seatedOnNose ? 0.22 : 0.35)
        );
        // When lifting the leader up, keep the leader inside our tow band (posErrM throttles if we stretch too far ahead)
        const liftLeadNudge = canEscortLift && signedGap < maxHoldBandM - 0.35 ? 0.55 : 0.0;
        const desiredSpeed = Math.max(
          minNoseSpeed,
          Math.min(
            maxNoseSpeed,
            canEscortLift
              ? Math.min(
                  groupAvgSpeed + roleCfg.domestiqueLiftSpeedBonusMps,
                  leaderSpeed + protectCfg.noseSpeedKp * posErrM + liftLeadNudge
                )
              : leaderSpeed + protectCfg.noseSpeedKp * posErrM
          )
        );
        const slotWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed || desiredSpeed,
          targetSpeedMps: desiredSpeed,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          crr: rider.currentCrr,
          accelTimeConstantSec: 2.6,
          maxAccelMps2: 0.45,
        });
        const floorWatts =
          (rider.currentGradient || 0) < -0.015
            ? 0
            : Math.round(rider.criticalPower * protectCfg.minPowerRatio);
        // Never stall below pack cohesion floor when already at or below group speed
        const packCohesionFloor =
          rider.speed <= groupAvgSpeed - 0.15
            ? Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.88))
            : Math.round(rider.criticalPower * 0.72);

        let noseWatts: number;
        if (canEscortLift) {
          const liftCpRatio = getHighSpeedMoveUpCpRatio(
            roleCfg.domestiqueLiftMaxCpRatio,
            groupAvgSpeed,
            targetLeader.positioningUrgency ?? 0,
            PELOTON_POSITIONING_CONFIG.speedElongation.domestiqueLiftHighSpeedMaxCpRatio
          );
          const maxLiftW = Math.round(rider.criticalPower * liftCpRatio);
          noseWatts = Math.max(
            Math.max(floorWatts, Math.min(packCohesionFloor, maxLiftW)),
            Math.min(maxLiftW, slotWatts)
          );
        } else if (seatedOnNose) {
          const maxNoseW = Math.round(rider.criticalPower * protectCfg.noseMaxPowerRatio);
          noseWatts = Math.max(
            Math.max(floorWatts, Math.min(packCohesionFloor, maxNoseW)),
            Math.min(maxNoseW, slotWatts)
          );
        } else if (signedGap > maxHoldBandM) {
          // Slightly too far ahead of the leader's nose: ease gently back without braking the pack
          const softEaseMax = Math.round(rider.criticalPower * 0.88);
          noseWatts = Math.max(
            Math.max(floorWatts, Math.min(packCohesionFloor, softEaseMax)),
            Math.min(softEaseMax, slotWatts)
          );
        } else {
          // Behind the leader's nose: move up smoothly into the +2.35m/+4.50m shield position
          const capRatio = leaderSurging
            ? protectCfg.catchupMaxPowerRatio
            : isAtPackNose
            ? 0.94
            : Math.min(protectCfg.catchupMaxPowerRatio, 1.04);
          noseWatts = Math.max(
            floorWatts,
            Math.min(Math.round(rider.criticalPower * capRatio), slotWatts)
          );
        }

        return {
          targetPower: noseWatts,
          posture: 'hoods' as AeroPosture,
          role: 'draft' as TacticalRole,
        };
      }

      const abreastAtNoseIn3D =
        typeof rider.lane3dM === 'number' &&
        Math.abs(signedGap) <= 1.8 &&
        rider.distance >= myGroup.leadDistance - 2.2 &&
        (rider.draftBenefit ?? 0) < 0.12;
      const shouldTuckBehindLeader =
        (targetLeaderPulling && signedGap <= 2.2) || abreastAtNoseIn3D;

      if (shouldTuckBehindLeader) {
        const leaderLane = targetLeader.pacelineLaneTargetM ?? targetLeader.lane3dM ?? 0.0;
        rider.pacelineLaneTargetM = pickClearLaneOffset(
          rider,
          [leaderLane, 0.0, -0.55, 0.55],
          myGroupRiders
        );
      } else {
        rider.pacelineLaneTargetM = pickClearLaneOffset(
          rider,
          [-0.55, 0.55, -0.95],
          myGroupRiders
        );
      }

      let escortWatts = draftEval.calculatedWatts;
      if (releaseLeaderAttackLate) {
        // Late race (>= 50% or <= 15km): let protected leader attack cleanly off the front into Group 1
        // instead of surging onto their wheel and towing rivals or entering the break with them.
        const packMatchEval = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed || groupAvgSpeed,
          leaderSpeedMps: groupAvgSpeed,
          gapMeters: BIKE_LENGTH + 0.8,
          targetGapMeters: BIKE_LENGTH + 0.8,
          isPackDraftMode: true,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
        });
        escortWatts = Math.min(
          draftEval.calculatedWatts,
          packMatchEval.targetWatts,
          Math.round(rider.criticalPower * 0.90)
        );
      } else if (shouldTuckBehindLeader && signedGap > -1.8) {
        const refPace = Math.min(targetLeader.speed || groupAvgSpeed, groupAvgSpeed);
        const targetEaseSpeed = Math.max(4.0, refPace - 0.55);
        const slotWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed || targetEaseSpeed,
          targetSpeedMps: targetEaseSpeed,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          crr: rider.currentCrr,
          accelTimeConstantSec: 2.8,
          maxAccelMps2: 0.45,
        });
        const floorWatts =
          (rider.currentGradient || 0) < -0.015 ? 0 : Math.round(rider.criticalPower * 0.48);
        escortWatts = Math.min(
          draftEval.calculatedWatts,
          Math.round(rider.criticalPower * 0.62),
          Math.max(floorWatts, slotWatts)
        );
      } else if (signedGap > 1.5) {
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

    // LATE-RACE DOMESTIQUE RULES (raceProgress >= 0.50 || distToGoMeters <= 15000):
    // 1. If their leader is in Group 1 while the domestique is behind, do NOT bridge or pull — sit in Group 2
    //    (and mark rival counter-attacks without pulling).
    // 2. If their leader is in Group 2 or worse and the domestique is further behind (under passive/sit-in or separate group),
    //    bridge up to help once >= 60s have passed since leader dropped from Group 1 (or immediately if leader was never in Group 1).
    const secondHalfLeader = protectedLeader ?? myLeader;
    const secondHalfLeaderGrpIdx = secondHalfLeader
      ? (lookup.groupIdxByRiderId.get(secondHalfLeader.id) ?? -1)
      : -1;

    if (
      isLateRaceWindow &&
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
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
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

    const isUserManagedSquad = Boolean(rider.isUserTeam || focusedUserTeammate);
    const squadOrderLeaderAnchor = isUserManagedSquad
      ? focusedUserTeammate && focusedUserTeammate.teamRole !== 'domestique'
        ? focusedUserTeammate
        : (protectedLeader ?? myLeader ?? focusedUserTeammate)
      : undefined;
    const squadAnchorGroupIdx = squadOrderLeaderAnchor
      ? (lookup.groupIdxByRiderId.get(squadOrderLeaderAnchor.id) ?? -1)
      : focusedGroupIdx;
    const sharesGroupWithUserSquadOrder = Boolean(
      isUserManagedSquad &&
        (sharesGroupWithFocusedPlayer ||
          (squadOrderLeaderAnchor && squadAnchorGroupIdx !== -1 && myGroupIdx === squadAnchorGroupIdx))
    );

    const allowUserTeamOnFlatSoloChase = Boolean(
      allowUserTeamAutoCoalition &&
        pelotonChaseThreatDom &&
        pelotonChaseThreatDom.gapMeters > 18 &&
        (pelotonChaseThreatDom.terrainKind === 'flat' || pelotonChaseThreatDom.terrainKind === 'rolling') &&
        pelotonChaseThreatDom.isSoloOrMicroBreak
    );

    // Player Team Orders (applies ONLY to the player's own managed squad when sharing a group with the focused rider/leader).
    // When NO explicit player Team Order overrides them, player AI domestiques auto-join URGENT / FULL_GAS / flat solo chase coalitions!
    if (
      isUserManagedSquad &&
      allowUserTeamAutoCoalition &&
      (isHighUrgencyPelotonChase || allowUserTeamOnFlatSoloChase) &&
      isLargePack &&
      isDesignatedPacer &&
      !rider.isPlayer &&
      !rider.isBonked &&
      wPrimeRatio >= minCoalitionChaseWPrime
    ) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '🚴',
      };
    }

    if (isUserManagedSquad && sharesGroupWithUserSquadOrder && playerTeamOrder && (focusedUserTeammate || squadOrderLeaderAnchor)) {
      // [1] SIT IN: Unassigned domestiques draft deep in the pack to recover W';
      // assigned Protectors hold the leader's nose automatically.
      if (playerTeamOrder === 'sit-in') {
        const isDomestiqueModeStageJob =
          focusedUserTeammate?.teamRole === 'domestique' &&
          (rider.stageJob === 'mark-gc' ||
            rider.stageJob === 'mark-kom' ||
            rider.stageJob === 'go-for-win');
        const allowBreakawayUnderSitIn =
          (rider.stageJob === 'breakaway' &&
            (myGroupRiders.length > 6 || myGroupIdx === 0)) ||
          isDomestiqueModeStageJob;
        if (!allowBreakawayUnderSitIn) {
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
      }

      // [3] CHASE (Auto Breakaway Coalition vs. Panic Close):
      //  - Caught all rivals ahead (gap === 0): settle calmly into low-cost front tempo (protectors hold nose).
      //  - Breakaway Mode (gap > ~60s): user team joins ChaseCoalition (handled above computeAiDecision);
      //    non-coalition protectors stay on nose, and small-group fallback pulls steadily at threshold.
      //  - Panic Close Mode (gap <= ~60s): immediate short, hard turns (108-125% CP for 20-40s).
      if (playerTeamOrder === 'chase') {
        const chaseCfg = TEAM_TACTICS_CONFIG.chase;
        const hasChaseTarget = teamTacticsContext
          ? teamTacticsContext.hasActiveChaseTarget
          : myGroupIdx > 0;
        const isPanicMode = Boolean(
          hasChaseTarget &&
            (teamTacticsContext
              ? teamTacticsContext.chaseSubMode === 'panic'
              : myGroupIdx > 0 &&
                groups[0] &&
                (groups[0].leadDistance - myGroup.leadDistance) / Math.max(4, myGroup.avgSpeed || 10) <=
                  chaseCfg.panicEnterGapSec)
        );
        const rotateWPrimeFloor =
          distToGoMeters <= 5000
            ? chaseCfg.panicFinal5kmWPrimeRatio
            : chaseCfg.panicRotateWPrimeRatio;

        if (rider.isBonked || wPrimeRatio < rotateWPrimeFloor) {
          rider.isPullOrderRecovering = true;
        } else if (wPrimeRatio >= Math.min(0.32, rotateWPrimeFloor + 0.12)) {
          rider.isPullOrderRecovering = false;
        }

        if (!hasChaseTarget) {
          // Catch-completion calm settle: never burn Panic Close watts on open road once break is caught
          const settleWorkers = selectUserTeamWorkers({
            groupRiders: myGroupRiders,
            teamName: rider.team || '',
            mode: 'control',
            maxWorkers: 1,
            minWPrimeRatio: 0.25,
            out: _userTeamWorkerScratch,
          });
          if (settleWorkers.some((w) => w.id === rider.id)) {
            if (canSafelyMergeToCenter(rider, myGroupRiders)) {
              rider.pacelineLaneTargetM = 0.0;
            }
            rider.pacelinePhase = 'pulling';
            const [sMin, sMax] = chaseCfg.caughtSettleTempoRange;
            const settleWatts = Math.round(rider.criticalPower * ((sMin + sMax) * 0.5));
            const regulatedSettle = calculateRegulatedPullWattage({
              rider,
              basePullWatts: settleWatts,
              myGroup,
              myGroupRiders,
              allRiders,
              minPullFloorRatio: 0.55,
              isUrgentLast10KmChase: false,
            });
            return {
              targetPower: regulatedSettle.targetWatts,
              posture: 'hoods',
              role: 'pull',
            };
          }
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

        if (!isPanicMode) {
          // Breakaway Mode: ChaseCoalition handles coalition riders above computeAiDecision.
          // Reserve protectors on leader's nose; if ChaseCoalition is inactive (small group < 6), fallback to threshold pull.
          if (myGroup.chaseCoalition?.active) {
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
          const smallGroupWorkers = selectUserTeamWorkers({
            groupRiders: myGroupRiders,
            teamName: rider.team || '',
            mode: 'control',
            maxWorkers: 2,
            minWPrimeRatio: 0.22,
            out: _userTeamWorkerScratch,
          });
          if (!smallGroupWorkers.some((w) => w.id === rider.id)) {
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
          rider.pacelinePhase = 'pulling';
          const steadyChaseWatts = Math.round(rider.criticalPower * (wPrimeRatio >= 0.35 ? 1.03 : 0.98));
          const regulatedBreakChase = calculateRegulatedPullWattage({
            rider,
            basePullWatts: steadyChaseWatts,
            myGroup,
            myGroupRiders,
            allRiders,
            minPullFloorRatio: 0.62,
            isUrgentLast10KmChase: distToGoMeters <= 10000,
          });
          return {
            targetPower: regulatedBreakChase.targetWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🔥',
          };
        }

        // Panic Close Mode (active threat gap <= ~60s): short hard 108-125% CP turns (20-40s),
        // recruiting unassigned domestiques first and reserving designated protectors until no other helpers remain.
        const panicWorkers = selectUserTeamWorkers({
          groupRiders: myGroupRiders,
          teamName: rider.team || '',
          mode: 'panic-chase',
          maxWorkers: chaseCfg.maxPanicWorkers,
          minWPrimeRatio: rotateWPrimeFloor,
          out: _userTeamWorkerScratch,
        });
        const panicIdx = panicWorkers.findIndex((w) => w.id === rider.id);

        if (panicIdx === -1 || rider.isPullOrderRecovering) {
          if (protectedLeader && protectedGroupIdx === myGroupIdx && !rider.isPullOrderRecovering) {
            return computeProtectorEscortDecision(protectedLeader);
          }
          rider.pacelinePhase = 'following';
          if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTargetM = 0.0;
          }
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          return {
            targetPower: Math.min(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.92)),
            posture: 'hoods',
            role: 'draft',
            triggerEmoji: rider.isPullOrderRecovering ? '💧' : undefined,
          };
        }

        // Preserve smooth shoulder peel-off when rotating off after a Panic turn
        if (rider.pacelinePhase === 'rotating-off') {
          const dropEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: dropEval.calculatedWatts,
            posture: 'hoods',
            role: 'pull',
            triggerEmoji: '↩️',
          };
        }

        const [turnMinSec, turnMaxSec] = chaseCfg.panicTurnDurationSec;
        const targetTurnSec = turnMinSec + (turnMaxSec - turnMinSec) * Math.min(1, Math.max(0, (wPrimeRatio - 0.25) / 0.55));
        const activeFrontPanic = panicWorkers[0];
        const isFrontPanicPuller =
          panicIdx === 0 ||
          rider.distance >= myGroup.leadDistance - 1.5;

        if (isFrontPanicPuller && panicWorkers.length >= 2 && (rider.pullTimer ?? 0) >= targetTurnSec) {
          rider.pacelinePhase = 'rotating-off';
          rider.pullTimer = 0;
          return {
            targetPower: Math.round(rider.criticalPower * 0.72),
            posture: 'hoods',
            role: 'pull',
            triggerEmoji: '↩️',
          };
        }

        if (!isFrontPanicPuller && activeFrontPanic && activeFrontPanic.id !== rider.id) {
          // Queued Panic worker #2/#3: slide up onto front puller's wheel ready to roll through
          const gapBehindFront = activeFrontPanic.distance - rider.distance;
          if (gapBehindFront > 4.0) {
            rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [-0.95, -1.50, 0.95], myGroupRiders);
            return {
              targetPower: Math.round(rider.criticalPower * 1.06),
              posture: 'drops',
              role: 'pull',
            };
          }
          rider.pacelinePhase = 'following';
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          return {
            targetPower: Math.max(draftEval.calculatedWatts, Math.round(rider.criticalPower * 0.85)),
            posture: 'drops',
            role: 'pull',
          };
        }

        // Active Front Panic Puller: 108-125% CP scaled by gap tightness & late-race urgency
        if (canSafelyMergeToCenter(rider, myGroupRiders)) {
          rider.pacelineLaneTargetM = 0.0;
        }
        rider.pacelinePhase = 'pulling';
        const [pMin, pMax] = chaseCfg.panicPowerRange;
        const gapSec = teamTacticsContext?.activeThreatGapSec ?? 30;
        const gapUrgency = Math.max(0, Math.min(1, 1 - gapSec / chaseCfg.panicExitGapSec));
        const lateUrgency = distToGoMeters <= 8000 ? 0.35 : 0;
        const panicRatio = Math.min(pMax, pMin + (pMax - pMin) * Math.min(1, gapUrgency * 0.75 + lateUrgency));
        const panicWatts = Math.round(rider.criticalPower * panicRatio);
        return {
          targetPower: panicWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🔥',
        };
      }

      // [4] ATTACK: Dispatch best eligible non-protecting domestique into breakaway / satellite / climb attack.
      // Designated protectors stay held back on the leader's nose unless zero other eligible teammates remain.
      if (playerTeamOrder === 'break') {
        const anyTeammateAttackingOrChasing = allRiders.some(
          (r) =>
            r.id !== rider.id &&
            r.team === rider.team &&
            r.teamRole === 'domestique' &&
            (r.targetRole === 'attack' || r.targetRole === 'bridge' || r.targetRole === 'follow-attack')
        );
        const attackCandidates = selectUserTeamWorkers({
          groupRiders: myGroupRiders,
          teamName: rider.team || '',
          mode: 'attack',
          maxWorkers: 1,
          minWPrimeRatio: 0.45,
          out: _userTeamWorkerScratch,
        });
        const designatedBreaker = attackCandidates[0];

        if (
          !rider.attackCooldown ||
          rider.attackCooldown <= 0
        ) {
          if (!anyTeammateAttackingOrChasing && designatedBreaker && designatedBreaker.id === rider.id) {
            const canBridgeBreakAhead =
              myGroupIdx > 0 &&
              groups[0] &&
              groups[0].riderIds.length <= 6 &&
              !groupAheadIsTeammateBreak &&
              groups[0].leadDistance - rider.distance > 18 &&
              groups[0].leadDistance - rider.distance <= 400;

            if (canBridgeBreakAhead && wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
              activatePlayerOrderedBreakaway(rider);
              rider.chaseCommitTimer = 10.0;
              const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
              return {
                targetPower: bridgeEval.calculatedWatts,
                posture: 'drops',
                role: 'bridge',
                triggerEmoji: '⚡',
                speech: 'Bridging to the breakaway!',
              };
            }
            if (wPrimeRatio >= 0.60) {
              activatePlayerOrderedBreakaway(rider);
              rider.attackCooldown = 45.0;
              rider.attackCommitTimer = 5.0;
              return {
                targetPower: computeAttackLaunchWatts(rider),
                posture: 'standing',
                role: 'attack',
                triggerEmoji: '⚡',
                speech: 'Launching team breakaway!',
              };
            }
          }
        }

        // Non-attacking protectors stay glued on leader's nose while teammate attacks
        if (protectedLeader && protectedGroupIdx === myGroupIdx) {
          return computeProtectorEscortDecision(protectedLeader);
        }
      }

      // [2] CONTROL (Smart Gatekeeper + Steady Front Tempo / Defensive Climb Tempo):
      //  - Also handles legacy 'work' when invoked in race mode by older callers/tests.
      //  - Recruits unassigned domestiques first; holds designated protectors on the player's nose.
      //  - Flat/rolling: 82-90% CP front tempo allowing low-threat breaks up to leash; auto-surges (102-115% CP)
      //    when a dangerous GC / stage-relevant rival attacks (`gatekeeperActive`).
      //  - Climbs: steady defensive mountain tempo (88-94% CP) to deter attacks while preserving W'.
      if (playerTeamOrder === 'control' || playerTeamOrder === 'work') {
        const ctrlCfg = TEAM_TACTICS_CONFIG.control;
        const gatekeeperActive = Boolean(teamTacticsContext?.gatekeeperActive);
        const controlWorkers = selectUserTeamWorkers({
          groupRiders: myGroupRiders,
          teamName: rider.team || '',
          mode: gatekeeperActive ? 'gatekeeper' : 'control',
          maxWorkers: gatekeeperActive ? ctrlCfg.maxGatekeeperWorkers : ctrlCfg.maxTempoWorkers,
          minWPrimeRatio: ctrlCfg.workerMinWPrimeRatio,
          out: _userTeamWorkerScratch,
        });
        const isControlWorker = controlWorkers.some((w) => w.id === rider.id);

        if (!isControlWorker || wPrimeRatio < 0.15 || rider.isBonked) {
          if (protectedLeader && protectedGroupIdx === myGroupIdx && !rider.isBonked && wPrimeRatio >= 0.18) {
            return computeProtectorEscortDecision(protectedLeader);
          }
          rider.pacelinePhase = 'following';
          if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTargetM = 0.0;
          }
          const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
          return {
            targetPower: draftEval.calculatedWatts,
            posture: 'hoods',
            role: 'draft',
            triggerEmoji: wPrimeRatio < 0.15 ? '💧' : undefined,
          };
        }

        // Preserve 'rotating-off' phase so updateGroupPacelines drops the rider smoothly along shoulder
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
          rider.pacelinePhase === 'pulling' ||
          controlWorkers[0]?.id === rider.id;

        if (!isActivePacePuller) {
          const gapBehindPaceFront = activeFrontPuller
            ? activeFrontPuller.distance - rider.distance
            : 0;
          const nonPaceBlockerAhead = myGroupRiders.some(
            (m) =>
              m.id !== rider.id &&
              m.targetRole !== 'pull' &&
              Math.abs(m.lane3dM ?? 0) < 0.55 &&
              m.distance > rider.distance + 0.1 &&
              m.distance - rider.distance <= 2.4
          );
          if (gapBehindPaceFront > 6.0 && nonPaceBlockerAhead) {
            rider.pacelineLaneTargetM = pickClearLaneOffset(
              rider,
              [-0.85, -1.38, -1.82],
              myGroupRiders
            );
            const catchPaceWatts = Math.min(
              Math.round(rider.criticalPower * (gatekeeperActive ? 1.06 : 0.98)),
              Math.max(
                Math.round(rider.criticalPower * 0.88),
                Math.round((activeFrontPuller?.power || rider.criticalPower * 0.85) + 15)
              )
            );
            return {
              targetPower: catchPaceWatts,
              posture: 'drops',
              role: 'pull',
              triggerEmoji: gatekeeperActive ? '🛡️' : '🚴',
            };
          }
          if (canSafelyMergeToCenter(rider, myGroupRiders)) {
            rider.pacelineLaneTargetM = 0.0;
          }
          const queuePullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: queuePullEval.calculatedWatts,
            posture: 'hoods',
            role: 'pull',
          };
        }

        const workAnchor = squadOrderLeaderAnchor || focusedUserTeammate!;
        const gapAheadOfFocused = rider.distance - workAnchor.distance;
        const desiredMaxGap = 2.4 + Math.min(2, Math.max(0, controlWorkers.findIndex((w) => w.id === rider.id))) * 2.2;

        const blockerInCenter = myGroupRiders.some(
          (m) =>
            m.id !== rider.id &&
            !(m.team === rider.team && m.teamRole === 'domestique' && m.id !== workAnchor.id) &&
            Math.abs(m.lane3dM ?? 0) < 0.55 &&
            m.distance > rider.distance + 0.1 &&
            m.distance - rider.distance <= 2.4
        );

        if (gapAheadOfFocused < 1.8 || (gapAheadOfFocused < desiredMaxGap - 0.5 && blockerInCenter)) {
          rider.pacelineLaneTargetM = pickClearLaneOffset(
            rider,
            [-0.85, -1.38, -1.82],
            myGroupRiders
          );
          rider.pacelinePhase = 'pulling';
          const advanceWatts = Math.min(
            Math.round(rider.criticalPower * (gatekeeperActive ? 1.12 : 1.00)),
            Math.max(
              Math.round(rider.criticalPower * 0.92),
              Math.round((workAnchor.power || rider.criticalPower * 0.85) + 22)
            )
          );
          return {
            targetPower: advanceWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: gatekeeperActive ? '🛡️' : '🚴',
          };
        }

        if (canSafelyMergeToCenter(rider, myGroupRiders)) {
          rider.pacelineLaneTargetM = 0.0;
        }
        rider.pacelinePhase = 'pulling';

        const isClimbControl =
          teamTacticsContext?.trainContextMode === 'mountain' ||
          rider.currentGradient >= TEAM_TACTICS_CONFIG.climbContext.enterGradient;

        let baseControlRatio: number;
        if (gatekeeperActive) {
          // Automatic Gatekeeper surge: neutralize dangerous GC / stage-relevant rival move
          const [gMin, gMax] = ctrlCfg.gatekeeperPowerRange;
          const threatSeverity = Math.max(
            0,
            Math.min(
              1,
              ((teamTacticsContext?.gatekeeperPeakThreatScore ?? 0.7) - ctrlCfg.gatekeeperThreatThreshold) /
                Math.max(0.1, 1 - ctrlCfg.gatekeeperThreatThreshold)
            )
          );
          baseControlRatio = gMin + (gMax - gMin) * threatSeverity;
          if (controlWorkers.length >= 2 && (rider.pullTimer ?? 0) >= ctrlCfg.gatekeeperTurnSec) {
            rider.pacelinePhase = 'rotating-off';
            rider.pullTimer = 0;
            return {
              targetPower: Math.round(rider.criticalPower * 0.74),
              posture: 'hoods',
              role: 'pull',
              triggerEmoji: '↩️',
            };
          }
        } else if (isClimbControl) {
          // Defensive mountain tempo: steady 88-94% CP to deter early attacks without draining team W'
          const [cMin, cMax] = ctrlCfg.climbTempoRange;
          const gradeFrac = Math.max(0, Math.min(1, ((rider.currentGradient || 0.05) - 0.045) / 0.05));
          baseControlRatio = cMin + (cMax - cMin) * gradeFrac;
        } else {
          // Flat/rolling Control: allow low-threat breaks up to leash at 82-90% CP; cap above leash at 94-100% CP
          const breakGapSec = teamTacticsContext?.controlBreakGapSec ?? 0;
          const leashSec = Math.max(30, teamTacticsContext?.controlLeashSec ?? ctrlCfg.defaultLeashSec);
          if (breakGapSec > leashSec) {
            const [overMin, overMax] = ctrlCfg.leashOverCapRange;
            const overFrac = Math.max(0, Math.min(1, (breakGapSec - leashSec) / 60));
            baseControlRatio = overMin + (overMax - overMin) * overFrac;
          } else if (breakGapSec > 1.0) {
            const [fMin, fMax] = ctrlCfg.flatTempoRange;
            const leashFrac = Math.max(0, Math.min(1, breakGapSec / leashSec));
            baseControlRatio = fMin + (fMax - fMin) * leashFrac;
          } else {
            const [fMin, fMax] = ctrlCfg.flatTempoRange;
            baseControlRatio = (fMin + fMax) * 0.5;
          }
        }

        let controlWatts = Math.round(rider.criticalPower * baseControlRatio);
        if (!gatekeeperActive) {
          if (gapAheadOfFocused > 8.0 || gapAheadOfFocused > desiredMaxGap + 3.6) {
            const leaderSpeed = workAnchor.speed || rider.speed;
            const speedPenalty = rider.speed > leaderSpeed + 0.3 ? 0.76 : 0.84;
            controlWatts = Math.min(controlWatts, Math.round(rider.criticalPower * speedPenalty));
          } else if (gapAheadOfFocused > desiredMaxGap + 2.0) {
            controlWatts = Math.round(controlWatts * 0.93);
          }
        }

        const regulatedControl = calculateRegulatedPullWattage({
          rider,
          basePullWatts: controlWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: gatekeeperActive ? 0.65 : 0.54,
          isUrgentLast10KmChase: gatekeeperActive,
        });

        return {
          targetPower: regulatedControl.targetWatts,
          posture: gatekeeperActive ? 'drops' : isClimbControl ? 'hoods' : 'drops',
          role: 'pull',
          triggerEmoji: gatekeeperActive ? '🛡️' : '🚴',
        };
      }
    }

    // If a domestique accidentally stepped just ahead of focused leader's group (<= 35m)
    // during Sit-In / Control / Chase orders, wait gently rather than riding off solo.
    if (
      !rider.playerOrderedBreakaway &&
      squadOrderLeaderAnchor &&
      squadOrderLeaderAnchor.team === rider.team &&
      squadAnchorGroupIdx !== -1 &&
      squadAnchorGroupIdx > myGroupIdx &&
      (playerTeamOrder === 'work' || playerTeamOrder === 'control' || playerTeamOrder === 'chase' || playerTeamOrder === 'sit-in') &&
      rider.distance - squadOrderLeaderAnchor.distance <= 35.0
    ) {
      const targetAnchorSpeed = Math.max(
        4.0,
        (groups[squadAnchorGroupIdx]?.avgSpeed ?? squadOrderLeaderAnchor.speed) - 0.35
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

    // Rival AI Smart Gatekeeper Parity:
    // Defending non-user GC/sprint squads evaluate breakaway/attack threats via the shared
    // zero-GC `evaluateControlThreat` helper so dangerous GC/stage moves trigger a controlled
    // Gatekeeper surge (102-115% CP) while low-threat moves stay on the leash.
    if (
      !isUserManagedSquad &&
      !rider.isPlayer &&
      !rider.isBonked &&
      rider.team &&
      myLeader &&
      !myLeader.hasFinished &&
      leaderGroupIdx === myGroupIdx &&
      rider.stageJob !== 'breakaway' &&
      rider.stageJob !== 'mark-gc' &&
      rider.stageJob !== 'mark-kom' &&
      wPrimeRatio >= TEAM_TACTICS_CONFIG.control.workerMinWPrimeRatio &&
      !rider.isPullOrderRecovering
    ) {
      const isDefendingGcOrSprintSquad =
        (myLeader.gcRank ?? 99) <= 3 ||
        myLeader.teamTarget === 'gc' ||
        myLeader.teamTarget === 'sprint' ||
        myLeader.isProtectedSprinter === true;
      if (isDefendingGcOrSprintSquad) {
        const ctrlCfg = TEAM_TACTICS_CONFIG.control;
        const stageKind = classifyStageThreatProfile(getActiveRoute());
        const threat = evaluateControlThreat({
          player: myLeader,
          playerGroup: myGroup,
          playerGroupIdx: myGroupIdx,
          groups,
          allRiders,
          stageKind,
          distToFinishKm: distToGoMeters / 1000,
          userTeamName: rider.team,
          excludeUserTeam: false,
        });
        if (
          threat.peakThreatScore >= ctrlCfg.gatekeeperThreatThreshold &&
          threat.peakThreatGapSec <= ctrlCfg.gatekeeperMaxGapSec
        ) {
          const gkWorkers = selectUserTeamWorkers({
            groupRiders: myGroupRiders,
            teamName: rider.team,
            mode: 'control',
            maxWorkers: ctrlCfg.maxGatekeeperWorkers,
            minWPrimeRatio: ctrlCfg.workerMinWPrimeRatio,
            out: _rivalGatekeeperWorkerScratch,
          });
          if (gkWorkers.some((w) => w.id === rider.id)) {
            if (canSafelyMergeToCenter(rider, myGroupRiders)) {
              rider.pacelineLaneTargetM = 0.0;
            }
            rider.pacelinePhase = 'pulling';
            const [gMin, gMax] = ctrlCfg.gatekeeperPowerRange;
            const surgeRatio = gMin + (gMax - gMin) * Math.min(1, Math.max(0, (wPrimeRatio - 0.25) / 0.5));
            const rawGkWatts = Math.round(rider.criticalPower * surgeRatio);
            const regulatedGk = calculateRegulatedPullWattage({
              rider,
              basePullWatts: rawGkWatts,
              myGroup,
              myGroupRiders,
              allRiders,
              minPullFloorRatio: 0.65,
              isUrgentLast10KmChase: distToGoMeters <= 10000,
            });
            return {
              targetPower: regulatedGk.targetWatts,
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🛡️',
            };
          }
        }
      }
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
            const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
            return {
              targetPower: bridgeEval.calculatedWatts,
              posture: 'drops',
              role: 'bridge',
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

        // Same group as protected leader: stay tucked beside them quietly (unless elected as their team's active chase tractor)
        if (protectedGroupIdx === myGroupIdx) {
          const protectedLeaderAttackingLate =
            isLateRaceWindow &&
            (protectedLeader.targetRole === 'attack' ||
              protectedLeader.power > protectedLeader.criticalPower * 1.25);
          const minProtectorChaseWPrime = minCoalitionChaseWPrime;
          if (
            !protectedLeaderAttackingLate &&
            isLargePack &&
            isDesignatedPacer &&
            !rider.isBonked &&
            wPrimeRatio >= minProtectorChaseWPrime
          ) {
            const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
            return {
              targetPower: pullEval.calculatedWatts,
              posture: rider.pacelinePhase === 'pulling' || myGroupIdx > 0 ? 'drops' : 'hoods',
              role: 'pull',
              triggerEmoji: '🚴',
            };
          }
          return computeProtectorEscortDecision(protectedLeader);
        }
      }
    }

    // JOB 2: 'breakaway' (seek breakaways after rollout, work hard in small lead escapes)
    if (rider.stageJob === 'breakaway') {
      if (!rider.isOneDayRace && rider.teamTarget === 'sprint') {
        const nextSprint = findNextUpcomingBanner(routeBanners, 'sprint', rider.distance);
        if (nextSprint) {
          const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
          const pointsRemain = getRemainingBannerPointsPlaces(nextSprint, allRiders) > 0;
          if (pointsRemain && distToSprint <= 340 && wPrimeRatio >= 0.30 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            startBannerContestSprint(rider, nextSprint);
            rider.attackCooldown = 30.0;
            rider.attackCommitTimer = 4.0;
            return {
              targetPower: calculateSprintPower(rider),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🟢',
              speech: 'Sprinting from the breakaway!',
            };
          }
          if (pointsRemain && distToSprint <= 720 && wPrimeRatio >= 0.25) {
            return {
              targetPower: Math.round(rider.criticalPower * 1.14),
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🟢',
            };
          }
        }
      } else if (!rider.isOneDayRace && rider.teamTarget === 'kom') {
        const nextKom = findNextUpcomingBanner(routeBanners, 'kom', rider.distance);
        if (nextKom) {
          const distToKom = nextKom.distanceKm * 1000 - rider.distance;
          const pointsRemain = getRemainingBannerPointsPlaces(nextKom, allRiders) > 0;
          if (pointsRemain && distToKom <= 380 && wPrimeRatio >= 0.30 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            startBannerContestSprint(rider, nextKom);
            rider.attackCooldown = 35.0;
            rider.attackCommitTimer = 4.0;
            return {
              targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🔴',
              speech: 'Sprinting for KOM points from breakaway!',
            };
          }
          if (pointsRemain && distToKom <= 950 && wPrimeRatio >= 0.25) {
            return {
              targetPower: Math.round(rider.criticalPower * 1.15),
              posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
              role: 'pull',
              triggerEmoji: '🔴',
            };
          }
        }
      }

      const rolloutKm = Math.min(2.5, totalDistanceKm * 0.05);
      const breakAlreadyEstablishedUpRoad =
        groups.length >= 2 &&
        groups[0].riderIds.length >= 2 &&
        groups[0].riderIds.length <= 5 &&
        myGroupIdx > 0 &&
        groups[0].leadDistance - rider.distance > 60;

      const smallBreakCanBridge =
        myGroupIdx > 0 &&
        groups[0] &&
        groups[0].riderIds.length <= 3 &&
        !teammateInFrontGroup &&
        !teammateAttackingAnywhere &&
        groups[0].leadDistance - rider.distance > 18 &&
        groups[0].leadDistance - rider.distance <= 220;

      if (
        distanceKm >= rolloutKm &&
        raceProgress >= 0.05 &&
        raceProgress <= 0.72 &&
        smallBreakCanBridge &&
        wPrimeRatio >= 0.50 &&
        (!rider.chaseCooldown || rider.chaseCooldown <= 0)
      ) {
        rider.chaseCommitTimer = 10.0;
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
          triggerEmoji: '⚡',
          speech: 'Bridging to the breakaway!',
        };
      }

      if (
        distanceKm >= rolloutKm &&
        raceProgress >= 0.05 &&
        raceProgress <= 0.72 &&
        !breakAlreadyEstablishedUpRoad &&
        myGroup.riderIds.length > 4 &&
        !teammateAttackingAnywhere &&
        !teammateInFrontGroup &&
        wPrimeRatio >= 0.65 &&
        (!rider.attackCooldown || rider.attackCooldown <= 0)
      ) {
        rider.attackCooldown = 65.0;
        rider.attackCommitTimer = 5.0;
        return {
          targetPower: computeAttackLaunchWatts(rider),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Jumping into the breakaway!',
        };
      }
      if (rider.playerOrderedBreakaway && rider.playerOrderedBreakawayHasSeparated) {
        if (!rider.isBonked && !rider.isRecoveringWPrime && wPrimeRatio >= 0.12) {
          const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
          return {
            targetPower: pullEval.calculatedWatts,
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🔥',
          };
        }
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        return {
          targetPower: draftEval.calculatedWatts,
          posture: 'hoods',
          role: 'draft',
          triggerEmoji: '💧',
        };
      }
      const isSmallLeadBreak = myGroupIdx === 0 && myGroup.riderIds.length <= 6;
      const minWorkWPrime = isSmallLeadBreak ? 0.12 : 0.22;
      if (myGroup.riderIds.length <= 6 && !rider.isBonked && wPrimeRatio >= minWorkWPrime) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: isSmallLeadBreak ? '🔥' : undefined,
        };
      }
      if (
        isLargePack &&
        isDesignatedPacer &&
        (breakAlreadyEstablishedUpRoad || myGroupIdx > 0 || raceProgress > 0.72 || distToGoMeters <= 10000) &&
        !rider.isBonked &&
        wPrimeRatio >= minCoalitionChaseWPrime
      ) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' || myGroupIdx > 0 ? 'drops' : 'hoods',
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
      const markedAttackingInGroup =
        !hasActiveGroupPassTracking
          ? myGroupRiders.find(
              (other) =>
                !other.attackReactionTargetId &&
                (!isTeamFirstQuarterRestricted || isTopTenRatedInField(other, allRiders)) &&
                isMarkedRivalForJob(rider, other) &&
                (other.targetRole === 'attack' ||
                  (other.targetRole !== 'draft' && other.targetRole !== 'pull' && other.power > other.criticalPower * 1.38))
            )
          : undefined;
      const markedAheadClose =
        !isFirstQuarterTeamCalmBreak
          ? allRiders.find((other) => {
              if (!isMarkedRivalForJob(rider, other)) return false;
              if (isTeamFirstQuarterRestricted && !isTopTenRatedInField(other, allRiders)) return false;
              const gIdx = lookup.groupIdxByRiderId.get(other.id) ?? -1;
              const gap = other.distance - rider.distance;
              return gIdx !== -1 && gIdx < myGroupIdx && gap > 0 && gap <= 160;
            })
          : undefined;

      if ((markedAttackingInGroup || markedAheadClose) && wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        if (markedAttackingInGroup) {
          rider.attackReactionTargetId = markedAttackingInGroup.id;
          rider.followTargetId = markedAttackingInGroup.id;
          const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
          return {
            targetPower: followEval.calculatedWatts,
            posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
            role: 'follow-attack',
            triggerEmoji: '🎯',
            speech: 'Marking contender move!',
          };
        }
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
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
      const isLatePhase = raceProgress >= 0.72 || distToGoMeters <= 10000;
      const keepPullingForUrgentChase =
        myGroupIdx > 0 &&
        !groupAheadIsTeammateBreak &&
        (distToGoMeters > 5000 ||
          (isHighUrgencyPelotonChase && distToGoMeters > 2500) ||
          wPrimeRatio < 0.55);
      if (
        (!isLatePhase || keepPullingForUrgentChase) &&
        isLargePack &&
        isDesignatedPacer &&
        !rider.isBonked &&
        wPrimeRatio >= minCoalitionChaseWPrime
      ) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' || myGroupIdx > 0 ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
      if (isLatePhase && wPrimeRatio >= 0.65 && (!rider.attackCooldown || rider.attackCooldown <= 0) && Math.random() < Math.min(0.22, 0.025 * dtSeconds)) {
        rider.attackCooldown = 50.0;
        rider.attackCommitTimer = 5.0;
        return {
          targetPower: computeAttackLaunchWatts(rider),
          posture: 'standing',
          role: 'attack',
          triggerEmoji: '⚡',
          speech: 'Going for the stage win!',
        };
      }
      if (myGroupIdx > 0 && isLatePhase && !groupAheadIsTeammateBreak && wPrimeRatio >= 0.55 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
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
    // and only if no teammate is already attacking, bridging, or up the road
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
      rider.attackCommitTimer = 5.0;
      return {
        targetPower: computeAttackLaunchWatts(rider),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'Testing the peloton!',
      };
    }

    // A) Domestique in a group AHEAD of their leader's group:
    // Do not work (sit in / draft), EXCEPT follow opponent attacks in their group (unless teammate already chasing/attacking)
    if (leaderGroupIdx !== -1 && myGroupIdx < leaderGroupIdx) {
      if (opponentAttackingInGroup && opponentAttackerInGroup && !teammateChasing && !teammateAttackingAnywhere && wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        rider.chaseCommitTimer = 10.0;
        rider.attackReactionTargetId = opponentAttackerInGroup.id;
        rider.followTargetId = opponentAttackerInGroup.id;
        const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
        return {
          targetPower: followEval.calculatedWatts,
          posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
          role: 'follow-attack',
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
      const minLegacyPacerWPrime = minCoalitionChaseWPrime;
      if (isDesignatedPacer && wPrimeRatio >= minLegacyPacerWPrime && !rider.isBonked) {
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: pullEval.calculatedWatts,
          posture: rider.pacelinePhase === 'pulling' || myGroupIdx > 0 ? 'drops' : 'hoods',
          role: 'pull',
          triggerEmoji: '🚴',
        };
      }
      // Pillar 8: Cruising domestique without a front-work assignment steps onto their leader's
      // nose to keep them in the draft (and lift them up if unhappy with position) whenever
      // the leader has no teammate currently shielding them in this pack.
      if (
        myLeader &&
        !myLeader.hasFinished &&
        leaderGroupIdx === myGroupIdx &&
        !rider.isBonked &&
        wPrimeRatio >= 0.35
      ) {
        let leaderAlreadyShielded = false;
        let bestIdleDomId: string | null = null;
        let bestIdleDistDiff = Infinity;
        let bestIdleBib = Infinity;
        for (let i = 0; i < myGroupRiders.length; i++) {
          const m = myGroupRiders[i];
          if (m.team !== rider.team || m.hasFinished || m.isBonked || m.teamRole !== 'domestique') {
            continue;
          }
          if (
            m.id !== rider.id &&
            (m.isHoldingLeaderNose || m.stageJob === 'protect-leader')
          ) {
            leaderAlreadyShielded = true;
            break;
          }
          if (
            controllingPacerIds.has(m.id) ||
            m.targetRole === 'pull' ||
            m.targetRole === 'attack' ||
            m.targetRole === 'bridge' ||
            m.targetRole === 'recover' ||
            m.isPullOrderRecovering
          ) {
            continue;
          }
          const mWPrimeRatio = (m.wPrimeBal ?? m.wPrimeMax ?? 15000) / Math.max(1, m.wPrimeMax || 15000);
          if (mWPrimeRatio < 0.35) continue;
          const distDiff = Math.abs(m.distance - (myLeader.distance + 2.35));
          if (
            distDiff < bestIdleDistDiff - 0.01 ||
            (Math.abs(distDiff - bestIdleDistDiff) <= 0.01 && m.bib < bestIdleBib)
          ) {
            bestIdleDistDiff = distDiff;
            bestIdleBib = m.bib;
            bestIdleDomId = m.id;
          }
        }
        if (!leaderAlreadyShielded && bestIdleDomId === rider.id) {
          return computeProtectorEscortDecision(myLeader, true);
        }
      }
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }

    // Small groups / non-peloton fallback: follow opponent attacks unless a teammate is already covering
    if (opponentAttackingInGroup && opponentAttackerInGroup && wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
      if (!teammateChasing) {
        rider.chaseCommitTimer = 10.0;
        rider.attackReactionTargetId = opponentAttackerInGroup.id;
        rider.followTargetId = opponentAttackerInGroup.id;
        const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
        return {
          targetPower: followEval.calculatedWatts,
          posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
          role: 'follow-attack',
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
      const soloRecoverRatio =
        (rider.stageJob === 'breakaway' && myGroupIdxGlobal === 0 && !rider.isBonked) ||
        (rider.playerOrderedBreakaway && !rider.isBonked)
          ? 0.86
          : 0.75;
      return {
        targetPower: Math.round(rider.criticalPower * soloRecoverRatio),
        posture: 'hoods',
        role: 'recover',
        triggerEmoji: '💧',
      };
    }
    const soloGroupAhead = myGroupIdxGlobal > 0 ? groups[myGroupIdxGlobal - 1] : undefined;
    const soloGapToImmediatelyAhead = soloGroupAhead ? soloGroupAhead.leadDistance - rider.distance : 0;
    const soloGapToFront = groups[0] ? groups[0].leadDistance - rider.distance : 0;
    const soloGapAhead = soloGroupAhead ? Math.max(soloGapToImmediatelyAhead, soloGapToFront) : 0;

    // Enforce late-race rules for solo domestiques too:
    const soloSecondHalfLeader = protectedLeader ?? myTeamLeaderSafe;
    const soloSecondHalfLeaderGrpIdx = soloSecondHalfLeader
      ? (lookup.groupIdxByRiderId.get(soloSecondHalfLeader.id) ?? -1)
      : -1;
    const isDomestiqueSecondHalf = rider.raceMode === 'team' && rider.teamRole === 'domestique' && isLateRaceWindow;
    const secondHalfBlocksSoloBridge = Boolean(
      !rider.playerOrderedBreakaway &&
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
      !isFirstQuarterTeamCalmBreak &&
      (rider.raceMode !== 'team' ||
        secondHalfAllowsSoloRescue ||
        isSoloProtectorBehind ||
        hasStageJobPackBridgeNeed ||
        (!teammateInFrontGroup && !teammateAttackingAnywhere) ||
        (allowTeamBridge && !(isLateRaceWindow && myTeamLeaderSafe && leaderGroupIdxGlobal === 0 && myGroupIdxGlobal > 0)));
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
      const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
      return {
        targetPower: bridgeEval.calculatedWatts,
        posture: 'drops',
        role: 'bridge',
        triggerEmoji: '🎯',
      };
    }

    // If a team domestique accidentally rode just off the front of their leader's group (<= 40m)
    // without an active breakaway move, ease smoothly back onto the front of the leader's group.
    if (
      !rider.playerOrderedBreakaway &&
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

    if ((myGroupIdxGlobal === 0 || rider.playerOrderedBreakaway) && rider.stageJob === 'breakaway' && !rider.isBonked) {
      const soloBreakMult = wPrimeRatio >= 0.45 ? 1.07 : wPrimeRatio >= 0.25 ? 1.02 : 0.97;
      return {
        targetPower: Math.round(rider.criticalPower * soloBreakMult),
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '🔥',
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
    !isTeamFirstQuarterRestricted &&
    !teamBlocksNewAttack &&
    combinedAttackFactor > 0 &&
    wPrimeRatio >= minWPrimeForRetry;

  const myGroupRidersForSection4 = myGroup ? (lookup.groupRidersByIdx[myGroupIdxGlobal] ?? []) : [];

  // Check if someone in the rider's group is already actively attacking
  const someoneAttacking = myGroup
    ? myGroupRidersForSection4.some((other) => other.id !== rider.id && other.targetRole === 'attack')
    : false;

  // Check if an approaching rider is within 15m behind who can help share the chase
  const approachingRiderBehind = hasApproachingRiderBehind15m;

  // Early-race conservation: In the first 3.5 km (or while protecting a teammate ahead), skip reactive chasing
  const isEarlyRace = distanceKm < 3.5;
  const teamAllowsGroupBridge =
    rider.raceMode !== 'team' ||
    (!teammateAttackingAnywhere && !teammateChasingAnywhere && !teammateInFrontGroup) ||
    allowTeamBridge;

  const isLargeTeamPelotonSection4 = myGroup ? (lookup.isTeamPelotonByIdx[myGroupIdxGlobal] ?? false) : false;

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
        distToGoMeters <= 10000 ||
        (rider.stageJob === 'gain-gc' && Boolean(stageProfile.biggestClimbSectorId && sector.id === stageProfile.biggestClimbSectorId))));

  const dangerousAttackerAhead =
    !hasActiveGroupPassTracking && !isEarlyRace && teamAllowsGroupBridge && riderRespondsInTeamPeloton
      ? allRiders.find((r) => {
          if (r.id === rider.id || (r.team && r.team === rider.team)) return false;
          if (r.attackReactionTargetId || isNonBreakawayBannerContestSprint(r)) return false;
          if (r.distance < rider.distance || r.distance - rider.distance > 50.0) return false;
          if (r.targetRole !== 'attack' && r.power <= r.criticalPower * 1.35) return false;
          if (isTeamFirstQuarterRestricted && !isTopTenRatedInField(r, allRiders)) return false;
          if (isLowThreatEarlyGcDomestique(r, raceProgress)) {
            return rider.stageJob === 'breakaway' && r.distance - rider.distance <= 35.0;
          }
          if (hasSelectiveMarkingJob) {
            return (
              isMarkedRivalForJob(rider, r) ||
              (rider.stageJob === 'protect-gc' && distToGoMeters <= 5000 && isDangerousAttacker(r, raceProgress, allRiders))
            );
          }
          return isDangerousAttacker(r, raceProgress, allRiders);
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
        rider.attackReactionTargetId = dangerousAttackerAhead.id;
        rider.followTargetId = dangerousAttackerAhead.id;
        tryApplyDirectStatusEmoji(rider, '⚡', 1.8, 20.0);
      }
    }

    // Rouleurs, marking jobs, and fit contenders enter follow-attack to catch the attacker's wheel/group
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
      rider.attackReactionTargetId = dangerousAttackerAhead.id;
      rider.followTargetId = dangerousAttackerAhead.id;
      const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
      return {
        targetPower: followEval.calculatedWatts,
        posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
        role: 'follow-attack',
        triggerEmoji: '🎯',
      };
    }
  }

  const myGroupIdx = myGroupIdxGlobal;

  // Explicit Domestique [5] Pilot Lock: Leader stays glued to the piloting human domestique's wheel
  // and matches their surges deep into W' (respecting bonk limits) instead of drifting into passive cruising.
  if (rider.pilotedByRiderId && !rider.isBonked) {
    const pilotGlue = computeProtectedLeaderWheelGlueDecision(rider, allRiders);
    if (pilotGlue && pilotGlue.isPiloted) {
      rider.followTargetId = pilotGlue.protectorId;
      rider.isMovingUp = false;
      return {
        targetPower: pilotGlue.targetPower,
        posture: pilotGlue.posture,
        role: 'draft',
      };
    }
  }

  // Player explicit Breakaway Cooperation Choice ('pull' vs 'sit-in') in AI Auto Mode (2-6 rider groups):
  if (
    rider.isPlayer &&
    !isHumanControlledRider(rider) &&
    !rider.isBonked &&
    !rider.isRecoveringWPrime &&
    myGroup &&
    myGroup.riderIds.length >= 2 &&
    myGroup.riderIds.length <= 6 &&
    rider.breakawayCoopChoice
  ) {
    if (rider.breakawayCoopChoice === 'sit-in') {
      const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
      return {
        targetPower: draftEval.calculatedWatts,
        posture: 'hoods',
        role: 'draft',
      };
    }
    if (rider.breakawayCoopChoice === 'pull' && wPrimeRatio >= 0.15) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: rider.pacelinePhase === 'pulling' ? 'drops' : 'hoods',
        role: 'pull',
      };
    }
  }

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
    !isHumanControlledRider(rider) &&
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
      };
    }
    const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
    const wheelGlue = computeProtectedLeaderWheelGlueDecision(rider, allRiders);
    if (wheelGlue && wheelGlue.targetPower > draftEval.calculatedWatts) {
      rider.followTargetId = wheelGlue.protectorId;
      return {
        targetPower: wheelGlue.targetPower,
        posture: wheelGlue.posture,
        role: 'draft' as TacticalRole,
      };
    }
    if (wheelGlue) {
      rider.followTargetId = wheelGlue.protectorId;
    }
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

  if (rider.stageJob === 'breakaway' && !rider.isBonked) {
    // Leaders targeting Sprint or KOM in the breakaway still contest upcoming banners when points remain
    if (rider.teamTarget === 'sprint') {
      const nextSprint = findNextUpcomingBanner(routeBanners, 'sprint', rider.distance);
      if (nextSprint) {
        const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
        const pointsRemain = getRemainingBannerPointsPlaces(nextSprint, allRiders) > 0;
        if (pointsRemain && distToSprint <= 340 && wPrimeRatio >= 0.30 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextSprint);
          rider.attackCooldown = 30.0;
          rider.attackCommitTimer = 4.0;
          return {
            targetPower: calculateSprintPower(rider),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🟢',
            speech: 'Sprinting from the breakaway!',
          };
        }
        if (pointsRemain && distToSprint <= 720 && wPrimeRatio >= 0.25) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.14),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🟢',
          };
        }
      }
    } else if (rider.teamTarget === 'kom') {
      const nextKom = findNextUpcomingBanner(routeBanners, 'kom', rider.distance);
      if (nextKom) {
        const distToKom = nextKom.distanceKm * 1000 - rider.distance;
        const pointsRemain = getRemainingBannerPointsPlaces(nextKom, allRiders) > 0;
        if (pointsRemain && distToKom <= 380 && wPrimeRatio >= 0.30 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextKom);
          rider.attackCooldown = 35.0;
          rider.attackCommitTimer = 4.0;
          return {
            targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🔴',
            speech: 'Sprinting for KOM points from breakaway!',
          };
        }
        if (pointsRemain && distToKom <= 950 && wPrimeRatio >= 0.25) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.15),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'pull',
            triggerEmoji: '🔴',
          };
        }
      }
    }

    const rolloutKm = Math.min(2.5, totalDistanceKm * 0.05);
    const smallBreakCanBridge =
      myGroupIdx > 0 &&
      groups[0] &&
      groups[0].riderIds.length <= 3 &&
      !teammateInFrontGroup &&
      !teammateAttackingAnywhere &&
      groups[0].leadDistance - rider.distance > 18 &&
      groups[0].leadDistance - rider.distance <= 220;

    if (
      distanceKm >= rolloutKm &&
      raceProgress >= 0.05 &&
      raceProgress <= 0.72 &&
      smallBreakCanBridge &&
      wPrimeRatio >= 0.50 &&
      (!rider.chaseCooldown || rider.chaseCooldown <= 0)
    ) {
      rider.chaseCommitTimer = 10.0;
      const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
      return {
        targetPower: bridgeEval.calculatedWatts,
        posture: 'drops',
        role: 'bridge',
        triggerEmoji: '⚡',
        speech: 'Bridging to the breakaway!',
      };
    }

    const isSmallLeadBreak = myGroupIdx === 0 && (!myGroup || myGroup.riderIds.length <= 6);
    if (isSmallLeadBreak && wPrimeRatio >= 0.12) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: 'drops',
        role: 'pull',
        triggerEmoji: '🔥',
      };
    }
    if (
      distanceKm >= rolloutKm &&
      raceProgress >= 0.05 &&
      raceProgress <= 0.72 &&
      myGroup &&
      myGroup.riderIds.length > 4 &&
      !teammateAttackingAnywhere &&
      !teammateInFrontGroup &&
      wPrimeRatio >= 0.65 &&
      (!rider.attackCooldown || rider.attackCooldown <= 0)
    ) {
      rider.attackCooldown = 65.0;
      rider.attackCommitTimer = 5.0;
      return {
        targetPower: computeAttackLaunchWatts(rider),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '⚡',
        speech: 'Jumping into the breakaway!',
      };
    }
  }

  // Protected Leader Shelter Gate (Team/Stage/Season pelotons):
  // Keep protected leaders sheltered in the draft behind the chase train;
  // leaders ONLY burn W' to chase/bridge directly if they have 0 remaining domestiques AND kmRemaining <= 8.
  const isTeamProtectedLeaderInPeloton = Boolean(
    rider.raceMode === 'team' &&
      isLeaderTeamRole(rider.teamRole) &&
      myGroupIdx > 0 &&
      isLargeTeamPelotonSection4
  );
  const remainingTeamDomestiquesInPeloton = isTeamProtectedLeaderInPeloton
    ? myGroupRidersForSection4.filter(
        (m) =>
          m.id !== rider.id &&
          m.team === rider.team &&
          m.teamRole === 'domestique' &&
          !m.hasFinished &&
          !m.isBonked &&
          (m.wPrimeMax && m.wPrimeMax > 0 ? m.wPrimeBal / m.wPrimeMax : 1.0) >= 0.10
      ).length
    : 0;
  const leaderMustShelterBehindChaseTrain =
    isTeamProtectedLeaderInPeloton &&
    (remainingTeamDomestiquesInPeloton > 0 || distToGoMeters > 8000);
  const leaderCanDirectLastResortChase =
    isTeamProtectedLeaderInPeloton &&
    remainingTeamDomestiquesInPeloton === 0 &&
    distToGoMeters <= 8000 &&
    !rider.isBonked &&
    wPrimeRatio >= 0.25 &&
    teamAllowsGroupBridge;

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
        if (other.attackReactionTargetId || isNonBreakawayBannerContestSprint(other)) return false;
        if (isTeamFirstQuarterRestricted && !isTopTenRatedInField(other, allRiders)) return false;
        const gIdx = lookup.groupIdxByRiderId.get(other.id) ?? -1;
        const gap = other.distance - rider.distance;
        const isInEarlierGroup =
          !leaderMustShelterBehindChaseTrain &&
          !isFirstQuarterTeamCalmBreak &&
          gIdx !== -1 &&
          gIdx < myGroupIdx &&
          gap > 0 &&
          gap <= 240;
        const isSurgingNearby =
          !hasActiveGroupPassTracking &&
          gIdx === myGroupIdx &&
          gap >= 0 &&
          gap <= 55 &&
          (other.targetRole === 'attack' || other.power > other.criticalPower * 1.32);
        return isInEarlierGroup || isSurgingNearby;
      });

      if (markedThreatAhead) {
        const isAttackMove = markedThreatAhead.targetRole === 'attack' || markedThreatAhead.power > markedThreatAhead.criticalPower * 1.32;
        if (isAttackMove && wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          rider.attackReactionTargetId = markedThreatAhead.id;
          rider.followTargetId = markedThreatAhead.id;
          const followEval = calculateTacticalWattage(rider, 'follow-attack', allRiders, groups);
          return {
            targetPower: followEval.calculatedWatts,
            posture: followEval.calculatedWatts > rider.criticalPower * 1.55 ? 'standing' : 'drops',
            role: 'follow-attack',
            triggerEmoji: '🛡️',
            speech: `Covering ${markedThreatAhead.name.split(' ').slice(-1)[0]}!`,
          };
        }
        if (wPrimeRatio >= 0.45 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🎯',
            speech: `Marking ${markedThreatAhead.name.split(' ').slice(-1)[0]}!`,
          };
        }
      }

      // If defending Sprint or KOM jersey, still contest matching banners when points places remain
      if (rider.stageJob === 'protect-sprint') {
        const nextSprint = findNextUpcomingBanner(routeBanners, 'sprint', rider.distance);
        if (nextSprint) {
          const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
          const pointsRemain = getRemainingBannerPointsPlaces(nextSprint, allRiders) > 0;
          if (pointsRemain && distToSprint <= 320 && wPrimeRatio >= 0.38 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            startBannerContestSprint(rider, nextSprint);
            rider.attackCooldown = 35.0;
            rider.attackCommitTimer = 4.0;
            return {
              targetPower: calculateSprintPower(rider),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🟢',
              speech: 'Defending green jersey points!',
            };
          }
          if (pointsRemain && distToSprint <= 680 && wPrimeRatio >= 0.30) {
            return {
              targetPower: Math.round(rider.criticalPower * 1.12),
              posture: 'drops',
              role: 'pull',
              triggerEmoji: '🟢',
            };
          }
        }
      } else if (rider.stageJob === 'protect-kom') {
        const nextKom = findNextUpcomingBanner(routeBanners, 'kom', rider.distance);
        if (nextKom) {
          const distToKom = nextKom.distanceKm * 1000 - rider.distance;
          const pointsRemain = getRemainingBannerPointsPlaces(nextKom, allRiders) > 0;
          if (pointsRemain && distToKom <= 360 && wPrimeRatio >= 0.40 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
            startBannerContestSprint(rider, nextKom);
            rider.attackCooldown = 35.0;
            rider.attackCommitTimer = 4.0;
            return {
              targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
              posture: 'standing',
              role: 'attack',
              triggerEmoji: '🔴',
              speech: 'Defending KOM points!',
            };
          }
          if (pointsRemain && distToKom <= 950 && wPrimeRatio >= 0.30) {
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
        !isFirstQuarterTeamCalmBreak &&
        (Boolean(myGroup && myGroup.riderIds.length <= 5) ||
          groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 6));
      if (rider.stageJob === 'protect-gc' && isDroppedFromPackProtect && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🟡',
          };
        }
      }

      if (leaderCanDirectLastResortChase && groups[0] && groups[0].leadDistance - rider.distance > 18) {
        if (wPrimeRatio >= 0.35 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🎯',
          };
        }
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: Math.max(pullEval.calculatedWatts, Math.round(rider.criticalPower * 1.08)),
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🔥',
        };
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
          !isTeamFirstQuarterRestricted &&
          distInClimb >= climbLenM * 0.20 &&
          wPrimeRatio >= 0.62 &&
          !someoneAttacking &&
          !teamBlocksNewAttack &&
          (!rider.attackCooldown || rider.attackCooldown <= 0);

        if (canLaunchClimbAttack) {
          rider.attackCooldown = 50.0;
          rider.attackCommitTimer = 5.0;
          return {
            targetPower: computeAttackLaunchWatts(rider),
            posture: 'standing',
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
      if (!stageProfile.biggestClimbSectorId && (distToGoMeters <= 6000 || (combinedAttackFactor >= 0.35 && isRollingKickerPre))) {
        if (wPrimeRatio >= 0.68 && canAttack && !someoneAttacking && Math.random() < Math.min(0.25, 0.022 * dtSeconds)) {
          rider.attackCooldown = 50.0;
          rider.attackCommitTimer = 5.0;
          return {
            targetPower: computeAttackLaunchWatts(rider),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🟡',
            speech: 'Launching GC move!',
          };
        }
      }

      // If dropped behind a larger pack (or in a small dropped tail split) before climb, bridge up if reserves allow
      const isDroppedFromPackGain =
        myGroupIdx > 0 &&
        !isFirstQuarterTeamCalmBreak &&
        (Boolean(myGroup && myGroup.riderIds.length <= 5) ||
          groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 6));
      if (isDroppedFromPackGain && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🟡',
          };
        }
      }

      // Conserve W' before the biggest climb (unless collaborating in a <=10-rider lead group after midpoint)
      return buildLeadGroupCoopOrDraftDecision();
    }

    // LEADER JOB: Earn Sprint Points (stay in Group 1 until final sprint banner, contest every sprint when points remain)
    if (rider.stageJob === 'earn-sprint-points') {
      const hasRemainingSprint = stageProfile.lastSprintKm !== null && distanceKm <= stageProfile.lastSprintKm + 0.15;
      const nextSprint = findNextUpcomingBanner(routeBanners, 'sprint', rider.distance);

      if (nextSprint) {
        const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
        const pointsRemain = getRemainingBannerPointsPlaces(nextSprint, allRiders) > 0;
        if (pointsRemain && distToSprint <= 340 && wPrimeRatio >= 0.35 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextSprint);
          rider.attackCooldown = 30.0;
          rider.attackCommitTimer = 4.0;
          return {
            targetPower: calculateSprintPower(rider),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🟢',
            speech: 'Sprinting for banner points!',
          };
        }
        if (pointsRemain && distToSprint <= 720 && wPrimeRatio >= 0.28) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.14),
            posture: 'drops',
            role: 'pull',
            triggerEmoji: '🟢',
          };
        }
      }

      // Fight to stay in Group 1 while sprints remain (or final 8km with no domestiques left),
      // keeping protected sprinters sheltered behind the chase train while domestiques are working.
      if (
        !leaderMustShelterBehindChaseTrain &&
        (hasRemainingSprint || distToGoMeters <= 8000) &&
        !isFirstQuarterTeamCalmBreak &&
        myGroupIdx > 0 &&
        teamAllowsGroupBridge &&
        wPrimeRatio >= 0.45
      ) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🟢',
          };
        }
      }

      return buildLeadGroupCoopOrDraftDecision();
    }

    // LEADER JOB: Earn KOM Points (stay in Group 1 until final KOM crest, kick over every KOM banner when points remain)
    if (rider.stageJob === 'earn-kom-points') {
      const hasRemainingKom = stageProfile.lastKomKm !== null && distanceKm <= stageProfile.lastKomKm + 0.15;
      const nextKom = findNextUpcomingBanner(routeBanners, 'kom', rider.distance);

      if (nextKom) {
        const distToKom = nextKom.distanceKm * 1000 - rider.distance;
        const pointsRemain = getRemainingBannerPointsPlaces(nextKom, allRiders) > 0;
        if (pointsRemain && distToKom <= 380 && wPrimeRatio >= 0.38 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextKom);
          rider.attackCooldown = 35.0;
          rider.attackCommitTimer = 4.0;
          return {
            targetPower: Math.min(rider.maxSprintPower, Math.round(rider.criticalPower * 1.48)),
            posture: 'standing',
            role: 'attack',
            triggerEmoji: '🔴',
            speech: 'Attacking for KOM points!',
          };
        }
        if (pointsRemain && distToKom <= 950 && wPrimeRatio >= 0.30) {
          return {
            targetPower: Math.round(rider.criticalPower * 1.15),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'pull',
            triggerEmoji: '🔴',
          };
        }
      }

      // Bridge back to Group 1 if KOM banners remain (letting low-threat early breaks go in first 25%)
      if (hasRemainingKom && !isFirstQuarterTeamCalmBreak && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.48) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 18 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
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
      const isLateWinWindow = raceProgress >= 0.72 || distToGoMeters <= 10000;
      const largePackAhead =
        myGroupIdx > 0 &&
        groups.slice(0, myGroupIdx).some((g) => g.riderIds.length >= 8);
      if ((isLateWinWindow || largePackAhead) && !isFirstQuarterTeamCalmBreak && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.50) {
        const gapAhead = Math.max(
          (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance,
          groups[0].leadDistance - rider.distance
        );
        if (gapAhead > 15 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🎯',
          };
        }
      }

      if (!isSprinterPhenotype && isLateWinWindow && canAttack && !someoneAttacking && wPrimeRatio >= 0.68) {
        const terrainOk = isMountainClimbPre || isRollingKickerPre || distToGoMeters <= 4000;
        if (terrainOk && Math.random() < Math.min(0.25, 0.025 * dtSeconds)) {
          rider.attackCooldown = 50.0;
          rider.attackCommitTimer = 5.0;
          return {
            targetPower: Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.44)),
            posture: rider.currentGradient > 0.05 ? 'standing' : 'drops',
            role: 'attack',
            triggerEmoji: '👑',
            speech: 'Attacking for the stage win!',
          };
        }
      }

      if (leaderCanDirectLastResortChase && groups[0] && groups[0].leadDistance - rider.distance > 18) {
        if (wPrimeRatio >= 0.35 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🎯',
          };
        }
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        return {
          targetPower: Math.max(pullEval.calculatedWatts, Math.round(rider.criticalPower * 1.08)),
          posture: 'drops',
          role: 'pull',
          triggerEmoji: '🔥',
        };
      }

      // Leaders targeting stage win work together in small <=10-rider lead groups past 50% (W' >= 20%),
      // or stay sheltered inside larger packs
      return buildLeadGroupCoopOrDraftDecision();
    }
  }

  // Trailing Group Pursuit: If behind the front group (> 25m gap, or > 18m inside final 10km),
  // riders with reserves commit to hard chasing/rotating instead of letting breakaways ride away
  // (skipped during first-25% non-top-10 breakaways and low-threat early breaks so breakaways can establish).
  const isLast10KmPursuit = distToGoMeters <= 10000;
  const isLast5KmPursuit = distToGoMeters <= 5000;
  const isFreshContenderForBridge = wPrimeRatio > 0.65 && rider.archetype !== 'wheelsucker';
  const isRouleurOrAllRounder = rider.archetype === 'rouleur' || rider.archetype === 'all-rounder';
  const isUrgentFinal10KmChaser =
    isLast10KmPursuit &&
    rider.archetype !== 'wheelsucker' &&
    (isSprinterPhenotype ? (!isLargeTeamPelotonSection4 && wPrimeRatio >= 0.50) : wPrimeRatio >= 0.35);
  const isIgnorableEarlyBreakAhead =
    myGroupIdx > 0 &&
    Boolean(myGroup) &&
    isLowThreatEarlyBreakawayGroup(groups[myGroupIdx - 1], myGroup!, allRiders);

  if (
    !leaderMustShelterBehindChaseTrain &&
    !rider.isRecoveringWPrime &&
    !rider.isBonked &&
    myGroupIdx > 0 &&
    teamAllowsGroupBridge &&
    !isFirstQuarterTeamCalmBreak &&
    !(isLargeTeamPelotonSection4 && isIgnorableEarlyBreakAhead) &&
    (isFreshContenderForBridge || isRouleurOrAllRounder || isUrgentFinal10KmChaser || leaderCanDirectLastResortChase)
  ) {
    const targetGroupAhead = groups[myGroupIdx - 1] || groups[0];
    const gapToAhead = targetGroupAhead.leadDistance - rider.distance;
    const gapToLeader = groups[0].leadDistance - rider.distance;
    const effectiveGap = Math.max(gapToAhead, gapToLeader);
    const minPursuitGapMeters = isLast10KmPursuit ? 18 : 25;

    if (effectiveGap > minPursuitGapMeters) {
      const groupHasCooperation = Boolean(approachingRiderBehind || (myGroup && myGroup.riderIds.length > 1));
      let actualPullersCount = 0;
      let actualChasersCount = 0;
      if (myGroup) {
        for (let k = 0; k < myGroupRidersForSection4.length; k++) {
          const member = myGroupRidersForSection4[k];
          if (member.targetRole === 'pull' || member.targetRole === 'bridge' || member.targetRole === 'follow-attack' || member.targetRole === 'attack') {
            actualPullersCount++;
          }
          if (member.targetRole === 'bridge' || member.targetRole === 'follow-attack' || member.targetRole === 'attack') {
            actualChasersCount++;
          }
        }
      }
      const groupStalled = Boolean(myGroup && myGroup.riderIds.length > 1 && actualPullersCount === 0);
      const maxCommitChasers = isLast5KmPursuit ? 3 : 2;
      const canLaunchLast10KmBridge =
        isLast10KmPursuit &&
        effectiveGap > 40 &&
        wPrimeRatio >= 0.55 &&
        (!rider.chaseCooldown || rider.chaseCooldown <= 0) &&
        actualChasersCount < maxCommitChasers &&
        (!isSprinterPhenotype || (!isLargeTeamPelotonSection4 && effectiveGap > 60)) &&
        (!isLargeTeamPelotonSection4 ||
          actualPullersCount === 0 ||
          isLeaderBehindFront ||
          rider.stageJob === 'win-stage' ||
          rider.stageJob === 'go-for-win');

      if (canLaunchLast10KmBridge) {
        rider.chaseCommitTimer = 10.0;
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
          triggerEmoji: '🎯',
        };
      }

      if (groupHasCooperation && !(groupStalled && wPrimeRatio > 0.65)) {
        // Rotate harder when carrying fresh W' or chasing down a breakaway inside the final 10 km
        const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
        const wPrimeBoostFactor = isLast10KmPursuit
          ? (isLast5KmPursuit
              ? (wPrimeRatio >= 0.50 ? 1.24 : 1.14)
              : (wPrimeRatio >= 0.50 ? 1.18 : 1.10)) +
            (wPrimeRatio > 0.65 ? Math.min(0.08, (wPrimeRatio - 0.65) * 0.24) : 0)
          : wPrimeRatio > 0.65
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
                minPullFloorRatio: isLast10KmPursuit ? 0.72 : 0.56,
                isUrgentLast10KmChase: isLast10KmPursuit,
              }).targetWatts
            : rawChaseWatts;

        return {
          targetPower: chaseWatts,
          posture: 'drops',
          role: 'pull',
          triggerEmoji: wPrimeRatio > 0.65 ? '💨' : undefined,
          speech:
            approachingRiderBehind && Math.random() < 0.08
              ? "Good, you're here! Let's rotate together to catch them!"
              : undefined,
        };
      } else if (wPrimeRatio >= 0.40 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
        // Isolated rider or stalled trailing pack with high W': commit to a full TT bridge
        rider.chaseCommitTimer = 10.0;
        const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
        return {
          targetPower: bridgeEval.calculatedWatts,
          posture: 'drops',
          role: 'bridge',
          triggerEmoji: '🎯',
        };
      }
    }
  }

  // Team Race cohesion hold: if a teammate is actively attacking or ahead in a breakaway (before final 20% / 10km and leader not behind),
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
    // Strained cooperation (<50 harmony): AI pullers grow disgruntled.
    // In non-team races, throttle mood badge re-triggers via harmonyBadgeCooldown so the badge flashes briefly instead of staying pinned.
    const canShowHarmonyBadge =
      rider.raceMode === 'team' || !rider.harmonyBadgeCooldown || rider.harmonyBadgeCooldown <= 0;
    if (canShowHarmonyBadge && rider.raceMode !== 'team') {
      rider.harmonyBadgeCooldown = 30.0;
    }
    triggerEmoji = canShowHarmonyBadge ? '😠' : undefined;

    if (effectiveHarmony < 25) {
      // Critical disgruntlement (<25 harmony): Contender harmony attacks are held back until past 50% of stage
      const isRouleur = hasPhenotype(rider, 'rouleur');
      const wantsInitialAttack = (!isRouleur && rider.bib % 2 === 1 && wPrimeRatio >= 0.60) ||
        (effectiveHarmony < 15 && !someoneAttacking && rider.archetype !== 'wheelsucker' && wPrimeRatio >= 0.60);
      const wantsCounterAttack = effectiveHarmony < 15 && someoneAttacking && rider.bib % 2 === 1 && (rider.archetype === 'puncheur' || rider.archetype === 'climber') && wPrimeRatio >= 0.60;

      if ((wantsInitialAttack || wantsCounterAttack) && canAttack) {
        targetPower = Math.round(rider.criticalPower * 1.45);
        posture = 'drops';
        role = 'attack';
        rider.attackCooldown = 45.0;
        rider.attackCommitTimer = 5.0;
        triggerEmoji = '😠';
        if (rider.raceMode !== 'team') {
          rider.harmonyBadgeCooldown = 30.0;
        }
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
            triggerEmoji: canShowHarmonyBadge ? '😤' : undefined,
            speech: "Nobody else is pulling, but I will keep working!",
          };
        }
        // Strike / refuse to pull: sit in and stop working
        const draftEval = calculateTacticalWattage(rider, 'draft', allRiders, groups);
        targetPower = draftEval.calculatedWatts;
        posture = 'hoods';
        role = 'draft';
        triggerEmoji = canShowHarmonyBadge ? '😤' : undefined;
        speech = "Nobody else is pulling! I'm sitting in!";
        return { targetPower, posture, role, triggerEmoji, speech };
      }
    } else {
      // Strained cooperation (25 <= effectiveHarmony < 50):
      // Progressively scaled tension attacks when harmony frays
      const tensionRisk = ((50 - effectiveHarmony) / 25) * 0.015 * Math.max(0.2, combinedAttackFactor);
      if (Math.random() < tensionRisk && wPrimeRatio >= 0.65 && canAttack) {
        targetPower = Math.round(rider.criticalPower * 1.35);
        posture = 'drops';
        role = 'attack';
        rider.attackCooldown = 50.0;
        rider.attackCommitTimer = 5.0;
        triggerEmoji = '😠';
        if (rider.raceMode !== 'team') {
          rider.harmonyBadgeCooldown = 30.0;
        }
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

  const isGC = hasPhenotype(rider, 'gc') || hasPhenotype(rider, 'all-rounder');
  const isClimber = hasPhenotype(rider, 'climber') || rider.archetype === 'climber';
  const isPuncheur = hasPhenotype(rider, 'puncheur') || rider.archetype === 'puncheur';
  const isBreakaway = hasPhenotype(rider, 'breakaway');
  const isTT = hasPhenotype(rider, 'time trialist');
  const isClassics = hasPhenotype(rider, 'classics');
  const isRouleur = hasPhenotype(rider, 'rouleur') || rider.archetype === 'rouleur';
  const isSprinter = hasPhenotype(rider, 'sprinter') || rider.archetype === 'sprinter';
  const isGravelOrCobbles = isPavéCobbles || sector.roadType === 'sterrato' || sector.roadType === 'ribinou' || sector.id.includes('cobble') || sector.id.includes('sterrato') || sector.id.includes('ribinou');

  // Target-Driven AI Classification Priorities (KOM / Sprint / GC) — legacy fallback when no explicit stageJob is set
  if (rider.teamTarget && !rider.isBonked && !rider.isRecoveringWPrime) {
    if (!rider.isOneDayRace && rider.teamTarget === 'kom') {
      const nextKom = findNextUpcomingBanner(routeBanners, 'kom', rider.distance);
      if (nextKom) {
        const distToKom = nextKom.distanceKm * 1000 - rider.distance;
        if (distToKom <= 350 && wPrimeRatio >= 0.45 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextKom);
          rider.attackCooldown = 40.0;
          rider.attackCommitTimer = 4.0;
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
    } else if (!rider.isOneDayRace && rider.teamTarget === 'sprint') {
      const nextSprint = findNextUpcomingBanner(routeBanners, 'sprint', rider.distance);
      if (nextSprint) {
        const distToSprint = nextSprint.distanceKm * 1000 - rider.distance;
        if (distToSprint <= 300 && wPrimeRatio >= 0.40 && (!rider.attackCooldown || rider.attackCooldown <= 0)) {
          startBannerContestSprint(rider, nextSprint);
          rider.attackCooldown = 40.0;
          rider.attackCommitTimer = 4.0;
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
      if (!isFirstQuarterTeamCalmBreak && myGroupIdx > 0 && teamAllowsGroupBridge && wPrimeRatio >= 0.55) {
        const gapAhead = (groups[myGroupIdx - 1]?.leadDistance ?? groups[0].leadDistance) - rider.distance;
        if (gapAhead > 20 && (!rider.chaseCooldown || rider.chaseCooldown <= 0)) {
          rider.chaseCommitTimer = 10.0;
          const bridgeEval = calculateTacticalWattage(rider, 'bridge', allRiders, groups);
          return {
            targetPower: bridgeEval.calculatedWatts,
            posture: 'drops',
            role: 'bridge',
            triggerEmoji: '🟡',
          };
        }
      }
    }
  }

  // Team Race AI Leader / Co-Leader Selection Point: progressively scaled attack opportunity
  if (
    rider.raceMode === 'team' &&
    (rider.teamRole === 'leader' ||
      rider.teamRole === 'secondary-leader' ||
      rider.teamRole === 'third-leader') &&
    (!rider.teamTarget || rider.teamTarget === 'gc' || (rider.teamTarget === 'kom' && isMountainClimb)) &&
    !isHumanControlledRider(rider) &&
    canAttack &&
    !someoneAttacking &&
    wPrimeRatio >= 0.65
  ) {
    const isSelectionPoint =
      ((isClimber || isGC || rider.teamTarget === 'gc' || rider.teamTarget === 'kom') && isMountainClimb) ||
      (isPuncheur && isRollingKicker) ||
      (isClassics && isGravelOrCobbles) ||
      (distanceKm >= totalDistanceKm - 8.0 && (isRollingKicker || isMountainClimb));

    if (isSelectionPoint && Math.random() < Math.min(0.25, 0.025 * dtSeconds * combinedAttackFactor)) {
      rider.attackCooldown = 60.0;
      rider.attackCommitTimer = 5.0;
      return {
        targetPower: computeAttackLaunchWatts(rider),
        posture: 'standing',
        role: 'attack',
        triggerEmoji: '👑',
        speech: 'Leader making a selection!',
      };
    }
  }

  // 1. GC RIDERS: Conserves energy, attacks near the end of long climbs
  if (isGC) {
    if (isMountainClimb) {
      const sectorDistMeters = (sector.endKm - sector.startKm) * 1000;
      const distIntoSector = rider.distance - sector.startKm * 1000;
      const isNearCrest = distIntoSector >= sectorDistMeters * 0.70 || distIntoSector >= sectorDistMeters - 1500;
      posture = rider.currentGradient > 0.06 ? 'standing' : 'hoods';

      if (isNearCrest && canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 80 && Math.random() < Math.min(0.25, 0.02 * dtSeconds * combinedAttackFactor)) {
        targetPower = computeAttackLaunchWatts(rider);
        posture = 'standing';
        role = 'attack';
        triggerEmoji = '👑';
        speech = 'GC attack near the summit!';
        rider.attackCooldown = 45.0;
        rider.attackCommitTimer = 5.0;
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

  // 2. CLIMBERS: Saves energy on flats, rides at or above threshold on climbs
  if (isClimber) {
    if (isMountainClimb) {
      posture = rider.currentGradient > 0.06 ? 'standing' : 'hoods';
      if (canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 75 && Math.random() < Math.min(0.25, 0.018 * dtSeconds * combinedAttackFactor)) {
        targetPower = computeAttackLaunchWatts(rider);
        posture = 'standing';
        role = 'attack';
        triggerEmoji = '⛰️';
        speech = 'Attacking on the mountain climb!';
        rider.attackCooldown = 45.0;
        rider.attackCommitTimer = 5.0;
        return { targetPower, posture, role, triggerEmoji, speech };
      }
      targetPower = Math.round(rider.criticalPower * 1.03);
      role = 'pull';
      return { targetPower, posture, role, triggerEmoji: '⛰️' };
    } else if (isFlatSector || isPavéCobbles) {
      return buildLeadGroupCoopOrDraftDecision();
    }
  }

  // 3. PUNCHEURS: Loves to attack on hills or the crest of a climb
  if (isPuncheur && isRollingKicker) {
    posture = rider.currentGradient > 0.05 ? 'standing' : 'drops';
    if (canAttack && !someoneAttacking && wPrimeRatio >= 0.65 && effectiveHarmony < 75 && Math.random() < Math.min(0.25, 0.02 * dtSeconds * combinedAttackFactor)) {
      targetPower = computeAttackLaunchWatts(rider);
      posture = 'standing';
      role = 'attack';
      triggerEmoji = '⚡';
      speech = 'Punching over the crest!';
      rider.attackCooldown = 40.0;
      rider.attackCommitTimer = 5.0;
      return { targetPower, posture, role, triggerEmoji, speech };
    }
  }

  // 4. BREAKAWAY: Rare early breakaway flyers (25%-65% race progress only), likes to pull in small groups
  if (isBreakaway) {
    if (!isQuietOpening && raceProgress <= 0.65 && distanceKm >= 3.5 && canAttack && !someoneAttacking && wPrimeRatio >= 0.80 && Math.random() < Math.min(0.10, 0.005 * dtSeconds * Math.max(1, combinedAttackFactor))) {
      targetPower = computeAttackLaunchWatts(rider);
      role = 'attack';
      triggerEmoji = '⚡';
      speech = 'Early breakaway attack!';
      rider.attackCooldown = 75.0;
      rider.attackCommitTimer = 5.0;
      return { targetPower, posture: 'standing', role, triggerEmoji, speech };
    }
    if (myGroup && myGroup.riderIds.length <= 5 && !rider.isBonked) {
      const pullEval = calculateTacticalWattage(rider, 'pull', allRiders, groups);
      return {
        targetPower: pullEval.calculatedWatts,
        posture: 'drops',
        role: 'pull',
      };
    }
  }

  // 5. TIME TRIALIST: Prefers bridge, launches solo attack with 5-10km to go
  if (isTT) {
    if (distanceKm >= totalDistanceKm - 10 && distanceKm <= totalDistanceKm - 4 && canAttack && !someoneAttacking && wPrimeRatio >= 0.60 && Math.random() < Math.min(0.25, 0.018 * dtSeconds * combinedAttackFactor)) {
      targetPower = computeAttackLaunchWatts(rider);
      role = 'attack';
      triggerEmoji = '⏱️';
      speech = 'Launching long-range time trial attack!';
      rider.attackCooldown = 50.0;
      rider.attackCommitTimer = 5.0;
      return { targetPower, posture: 'standing', role, triggerEmoji, speech };
    }
  }

  // 6. CLASSICS / ROUGH SURFACES: Smart, occasional attacks on gravel or cobbles (Classics or Classics-style Puncheur)
  if ((isClassics || isPuncheur) && isGravelOrCobbles) {
    const distIntoSector = rider.distance - sector.startKm * 1000;
    const sectorLengthMeters = Math.max(500, (sector.endKm - sector.startKm) * 1000);
    // Settle into the rough sector first: require at least 1,000m (or 35% of sector)
    const minSectorBuffer = Math.min(1000, sectorLengthMeters * 0.35);

    const attackChance = Math.min(0.25, 0.018 * dtSeconds * combinedAttackFactor);

    if (
      distanceKm >= 3.5 &&
      distIntoSector >= minSectorBuffer &&
      canAttack &&
      !someoneAttacking &&
      wPrimeRatio >= 0.70 &&
      effectiveHarmony < 85 &&
      Math.random() < attackChance
    ) {
      targetPower = computeAttackLaunchWatts(rider);
      posture = 'standing';
      role = 'attack';
      triggerEmoji = '🪨';
      rider.attackCooldown = 45.0; // 45-second cooldown to prevent immediate repeat attacks
      rider.attackCommitTimer = 5.0;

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

  // Rare late breakaway: Sven (bib 7)
  if (
    rider.bib === 7 &&
    wPrimeRatio >= 0.85 &&
    canAttack &&
    !someoneAttacking &&
    Math.random() < 0.002 * combinedAttackFactor
  ) {
    targetPower = computeAttackLaunchWatts(rider);
    role = 'attack';
    rider.attackCooldown = 60.0;
    rider.attackCommitTimer = 5.0;
    triggerEmoji = '⚡';
    speech = 'Breaking away!';
    return { targetPower, posture: 'standing', role, triggerEmoji, speech };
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

export interface AiGelDecisionOptions {
  feedStationsMeters?: number[];
  upcomingClimbGradient?: number;
  allowHumanAutoFuel?: boolean;
}

/**
 * Evaluates whether an AI rider (or auto-fueling player in AI-Auto / Smart Trainer mode)
 * should consume an available energy gel based on current glycogen (< 75%), strict 1-gel gut cap
 * (`activeGelRemaining === 0`), upcoming climbs, and approaching feed zones when holding 2/2 gels.
 */
export function shouldAiConsumeGel(
  rider: RiderState,
  distToGoMeters: number = Infinity,
  options?: AiGelDecisionOptions
): boolean {
  if (
    (!options?.allowHumanAutoFuel && isHumanControlledRider(rider)) ||
    rider.hasFinished ||
    rider.isBonked
  ) {
    return false;
  }

  const currentGels = getRiderGels(rider);
  if (currentGels <= 0) return false;
  if (getRiderActiveGelRemaining(rider) > 0) return false;
  if ((rider.gelCooldown ?? 0) > 0) return false;

  // Never waste gel inside the final 300m sprint dash unless critically empty
  if (distToGoMeters < 300 && rider.glycogenPercent > 25) return false;

  const maxGels = rider.maxGels ?? MAX_GELS;

  // Pre-feed-zone optimization: if holding 2/2 gels and approaching a feed zone within 3.5 km,
  // consume 1 gel early so the upcoming feed zone pickup isn't wasted against the pocket cap.
  if (currentGels >= maxGels && Array.isArray(options?.feedStationsMeters)) {
    const nextIdx = rider.nextFeedStationIndex ?? 0;
    const nextStationM = options.feedStationsMeters[nextIdx];
    if (
      typeof nextStationM === 'number' &&
      Number.isFinite(nextStationM) &&
      nextStationM > rider.distance &&
      nextStationM - rider.distance <= 3500 &&
      rider.glycogenPercent < 92
    ) {
      return true;
    }
  }

  // Standard proactive threshold: consume when glycogenPct < 0.75 (75%)
  if (rider.glycogenPercent < 75) return true;

  // Pre-climb / high-demand proactive trigger when approaching a climb or attacking with < 84% glycogen
  const upcomingGrad = options?.upcomingClimbGradient ?? 0;
  const isApproachingOrOnClimb =
    rider.currentGradient > 0.035 || upcomingGrad > 0.035;
  const isHighDemand =
    isApproachingOrOnClimb ||
    rider.targetRole === 'attack' ||
    rider.targetRole === 'bridge' ||
    rider.targetRole === 'follow-attack';

  return isHighDemand && rider.glycogenPercent < 84 && currentGels >= maxGels;
}

/**
 * Executes an AI energy gel intake if tactically warranted, queuing `activeGelRemaining = 0.12`
 * for gradual 15-minute gut absorption. Returns true if consumed.
 */
export function tryConsumeAiGel(
  rider: RiderState,
  distToGoMeters: number = Infinity,
  options?: AiGelDecisionOptions
): boolean {
  if (!shouldAiConsumeGel(rider, distToGoMeters, options)) return false;

  const currentGels = getRiderGels(rider);
  setRiderGels(rider, currentGels - 1);
  rider.activeGelRemaining = GEL_GLYCOGEN_FRACTION;
  rider.gelAbsorptionDurationSec =
    rider.gelAbsorptionDurationSec || GEL_ABSORPTION_DURATION_SEC;
  rider.gelCooldown = 0;

  tryApplyDirectStatusEmoji(rider, '🍌', 2.0, 20.0);

  return true;
}



