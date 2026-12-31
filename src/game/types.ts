/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SeasonCampaignLevel, UciRaceCategory } from './uciCategories.ts';
export type { SeasonCampaignLevel, UciRaceCategory };
import type {
  RaceFormationHudSummary,
  RaceFormationMode,
  RaceFormationRiderDirective,
  RaceFormationState,
} from './pacelineCoordinator.ts';

export type RiderArchetype =
  | 'climber'
  | 'rouleur'
  | 'puncheur'
  | 'sprinter'
  | 'all-rounder'
  | 'wheelsucker';

export type TacticalRole =
  | 'draft'         // Stay tucked on wheels, follow paceline, save W'
  | 'pull'          // Take turn at the front of the group, then rotate back
  | 'bridge'        // High-tempo effort to bridge across to the group ahead, then draft/pull
  | 'follow-attack' // Variable high wattage to catch an attacker's wheel/group, slow down, then draft/pull/attack
  | 'attack'        // Sudden explosive breakaway surge above CP
  | 'super-tuck'    // Downhill aerodynamic tuck
  | 'recover'       // Back off to ease heart rate and recover W'
  | 'auto';         // Balanced AI decision

export type AeroPosture = 'hoods' | 'drops' | 'super-tuck' | 'aero-tuck' | 'standing';

export type DifficultyLevel = 'easy' | 'normal' | 'hard' | 'expert';

export type TeamOrder = 'warmup' | 'work' | 'control' | 'sit-in' | 'chase' | 'break';

export type BreakawayCoopChoice = 'pull' | 'sit-in';

export type PlayerLaneSide = 'left' | 'right';

export type CompetitionTarget = 'gc' | 'kom' | 'sprint';

export type TourDivision = 'mens' | 'womens';

export const MENS_DEFAULT_TEAM_SIZE = 4;
export const WOMENS_DEFAULT_TEAM_SIZE = 4;
export const MIN_CUSTOM_TEAM_SIZE = 3;
export const MAX_CUSTOM_TEAM_SIZE = 8;
export const CUSTOM_TEAM_SIZE_OPTIONS = [3, 4, 5, 6, 7, 8] as const;

export function getDefaultTeamSizeForDivision(division: TourDivision = 'mens'): number {
  return division === 'womens' ? WOMENS_DEFAULT_TEAM_SIZE : MENS_DEFAULT_TEAM_SIZE;
}

export function clampCustomTeamSize(
  ridersPerTeam: number | undefined,
  division: TourDivision = 'mens'
): number {
  if (typeof ridersPerTeam !== 'number' || !Number.isFinite(ridersPerTeam)) {
    return getDefaultTeamSizeForDivision(division);
  }
  return Math.max(
    MIN_CUSTOM_TEAM_SIZE,
    Math.min(MAX_CUSTOM_TEAM_SIZE, Math.round(ridersPerTeam))
  );
}

export function getEffectiveSquadSizeForSelection(
  selection?: Pick<StageRaceTeamSelection, 'division' | 'ridersPerTeam' | 'seasonContext'> | null,
  divisionArg?: TourDivision
): number {
  const division: TourDivision = divisionArg ?? selection?.division ?? 'mens';
  const configuredSize =
    selection?.ridersPerTeam ?? selection?.seasonContext?.ridersPerTeam;
  return clampCustomTeamSize(configuredSize, division);
}

export type StageRaceTeamRole = 'leader' | 'secondary-leader' | 'third-leader' | 'domestique';

export type StageRaceOpponentMode = 'rival-match' | 'grand-tour-top5';

export type LeaderStageJob =
  | 'win-stage'
  | 'protect-gc'
  | 'gain-gc'
  | 'earn-sprint-points'
  | 'protect-sprint'
  | 'earn-kom-points'
  | 'protect-kom'
  | 'breakaway';

export type DomestiqueStageJob =
  | 'protect-leader'
  | 'protect-secondary'
  | 'protect-third'
  | 'lead-out'
  | 'breakaway'
  | 'mark-gc'
  | 'mark-kom'
  | 'go-for-win';

export type StageJob = LeaderStageJob | DomestiqueStageJob;

export type SprintTrainRiderStatus =
  | 'IDLE'
  | 'FORMING_TRAIN'
  | 'IN_TRAIN'
  | 'PEELING_OFF'
  | 'LAUNCHING'
  | 'WHEEL_SURFING';

export type SprintTrainPhase = 'ALIGNING' | 'PULLING';
export type SprintTrainMode = 'sprint' | 'mountain';
export type SprintTrainTargetKind = 'finish' | 'banner';

export interface SprintTrainAutoDisbandEvent {
  teamName: string;
  targetKind: SprintTrainTargetKind;
  bannerId: string | null;
  bannerName: string | null;
  reason: 'crossed' | 'points_claimed';
  elapsedSec: number;
  isPlayerTeam: boolean;
}

export interface TrainAnchor {
  teamName: string;
  trainMode?: SprintTrainMode; // 'sprint' (default, <= 3 riders) vs 'mountain' (climbs, <= 5 riders)
  targetKind?: SprintTrainTargetKind; // 'finish' (default) vs 'banner' (mid-race intermediate Sprint Banner)
  targetBannerId?: string | null;     // CourseBanner.id when targetKind === 'banner'
  targetBannerName?: string | null;   // Display name of target Sprint Banner
  targetDistanceM?: number;           // Exact course distance (m) of Sprint Banner or Finish Line
  laneIndex: number;       // 0..3 virtual corridor index (Far Left .. Far Right)
  laneNormX: number;       // -1..+1 normalized road corridor coordinate
  laneLabel: string;       // Human-readable corridor label ('Far Left', 'Center-Left', 'Center-Right', 'Far Right')
  anchorZ: number;         // Longitudinal course distance (m) of the virtual train head
  targetSpeedMps: number;  // Anchor forward speed (peloton front speed during ALIGNING, active pull pace during PULLING)
  pelotonFrontSpeedMps: number; // Latest peloton front speed (m/s) for ALIGNING speed hold & Look-Back throttle
  riderSpacingM: number;   // Slot spacing in meters (front puller at 0, Protected Sprinter at N)
  riderIds: string[];      // Ordered active train riders [slot 0 puller, ..., slot N Protected Sprinter/Leader]
  protectedSprinterId: string;
  teamSprintRating: number;
  triggeredAtMetersToGo: number;
  isPlayerTeam: boolean;
  /** True when the human player is actively commanding this train as leader/sprinter; false for AI & autonomous domestique trains. */
  isHumanLeaderControlled?: boolean;
  phase: SprintTrainPhase; // Decoupled state: ALIGNING (Form Train) vs PULLING (Full Gas / Drill It / AI trigger)
  fullGasActive: boolean;  // True when train is actively PULLING (player clicked Full Gas / Drill It or AI pull triggered)
  fullGasRiderId: string | null;
  lookBackWaiting: boolean; // True when slot 0 is throttling back to wait for slot 1 / Protected Sprinter gap
  lookBackThrottleFactor?: number; // Continuous 0..1 smooth look-back throttle for Mountain Train climbs
  pullGateCleared: boolean; // True once initial Look-Back attachment check passed in PULLING
  slot1GapM: number;        // Latest wheel-to-wheel gap (m) between slot 0 and slot 1
  sprinterGapM: number;     // Latest wheel-to-wheel gap (m) between Protected Sprinter/Leader and rider directly ahead
  currentPullerId: string | null;        // Active slot 0 rider ID assigned to the current distance slice
  currentPullerSliceM: number;           // Assigned target pull length (m) for current slot 0 puller
  currentPullerHandoffDistM: number;     // Distance-to-target (m) at which current slot 0 hands off / peels off
  packFrontGapM?: number;                // Distance (m) from slot 0 front puller to the head of the train's peloton group
  playerHipSurgeAccumSec?: number;       // Sustained seconds human anchor has surged past immediate wheel ahead (slot N-1)
  slowPullerAccumSec?: number;           // Sustained seconds AI mountain train slot-0 puller is bottlenecking pace vs climbing rivals
  rivalGapAccumSec?: number;             // Sustained seconds a climbing rival is beyond the abandon threshold ahead of AI star climber
  rivalThreatGapM?: number;              // Latest distance gap (m) to nearest dangerous climbing rival ahead of train anchor
  rivalThreatGapSec?: number;            // Latest time gap (s) to nearest dangerous climbing rival ahead of train anchor
}

export interface SprintTrainCoordinatorState {
  activeTrains: Record<string, TrainAnchor>;
  laneOwners: Array<string | null>; // Length 3 or 4 virtual lanes -> owning teamName or null
  playerFormCommandActive: boolean;
  playerManuallyDisbanded?: boolean;
  playerManuallyDisbandedTargetId?: string | null; // Target ID ('finish' or bannerId) manually disbanded by player
  playerFullGasRiderId: string | null;
  playerFullGasTimerSec: number;
  lastUpdateElapsedSec: number;
  lastAutoDisbandEvent?: SprintTrainAutoDisbandEvent | null;
  lateAttackGapM?: number;
  lateAttackTargetSpeedMps?: number;
  lateAttackTeam?: string | null;
  pullingTrainTeam?: string | null;
  aiMountainTrainCooldownUntilSec?: Record<string, number>; // Team name -> elapsedSec until AI can auto-reform mountain train after rival-gap abandon
  pullingTrainFrontZ?: number;
  pullingTrainTailZ?: number;
  pullingTrainSpeedMps?: number;
  pullingTrainGroupId?: string | null;
}

export type CourseArchetype =
  | 'pure-sprint'
  | 'reduced-sprint'
  | 'cobbles'
  | 'punchy-classic'
  | 'medium-mountain'
  | 'high-mountain-gc';

export type TeamStageGoal =
  | 'sprint-stage'
  | 'classics-win'
  | 'gc-mountain-assault'
  | 'protect-gc'
  | 'stage-hunt-breakaway';

export interface StageTacticalProfile {
  biggestClimbSectorId: string | null;
  biggestClimbName: string | null;
  biggestClimbStartKm: number;
  biggestClimbEndKm: number;
  lastKomKm: number | null;
  lastSprintKm: number | null;
  komCount: number;
  sprintCount: number;
  isMountainStage: boolean;
  isSprintStage: boolean;
  archetype?: CourseArchetype;
  allowsSprintFinish?: boolean;
}

export interface StageRaceTeamSelection {
  division?: TourDivision;
  teamName: string;
  countryCode?: string; // ISO-3 country code when representing a National Team (World Championships)
  worldChampPelotonSize?: number; // Chosen total peloton size (8..150) for World Championships
  ridersPerTeam?: number; // Customizable riders per team (3..8, default 4) in Single Race, Stage Race & Season Mode
  riderIds: string[]; // Selected ProRiderDefinition IDs: [L1, L2?, L3?, ...Doms]
  playerRiderId?: string; // Canonical ProRiderDefinition ID of the player's rider (defaults to riderIds[0] if omitted)
  leaderCount?: 1 | 2 | 3; // Defaults to 2 for backwards-compatibility
  teamCount?: number; // Total teams in race (defaults to 6 teams)
  leaderTarget: CompetitionTarget;
  secondaryLeaderTarget: CompetitionTarget;
  thirdLeaderTarget?: CompetitionTarget;
  protectedSprinterId?: string; // Pre-race designated Protected Sprinter canonical/pro ID
  leadOutOrderIds?: string[]; // Ordered Lead-Out rider IDs: [Lead-Out 1 (final pilot fish), Lead-Out 2 (penultimate), ...]
  sprintTrainIncludedIds?: string[]; // Pre-race opted-in squad rider IDs eligible to join the Sprint Train when in the sprinter's group
  opponentMode: StageRaceOpponentMode;
  uciCategory?: UciRaceCategory;
  isStageRace?: boolean;
  seasonContext?: SeasonSelectionContext;
}

export type TrainingStyle = 'paceline' | 'chaingang';

export type ChaingangIntensity = 'endurance' | 'tempo' | 'smashfest';

export type ChaingangMode = 'rolling' | 'regroup';

export type ChaingangPhase =
  | 'ADVANCING'
  | 'CROSSING_TOP'
  | 'RECOVERING'
  | 'CROSSING_BOTTOM'
  | 'REGROUP';

export type ChaingangCueId =
  | 'roll-through'
  | 'ease-off'
  | 'jump-on'
  | 'half-wheeling'
  | 'hold-wheel'
  | 'regrouping'
  | 'regroup-lead'
  | 'regroup-in-slot'
  | 'regroup-move-up'
  | 'regroup-ease-back';

export interface ChaingangCue {
  id: ChaingangCueId;
  text: string;
  tone: 'neutral' | 'action' | 'warning' | 'urgent';
}

export interface ChaingangPlayerRegroupStatus {
  slotNumber: number; // 1-based target slot in current road order (1 = front)
  totalRiders: number;
  aheadRiderId: string | null;
  aheadRiderName: string | null;
  behindRiderId: string | null;
  behindRiderName: string | null;
  gapErrorM: number; // >0 means behind target slot (move up), <0 means ahead (ease back)
  leaderTargetWatts: number;
  alignment: 'lead-front' | 'in-slot' | 'move-up' | 'ease-back';
  isTrainerControlled: boolean;
}

export interface GroupChaingangState {
  style?: TrainingStyle; // 'chaingang' (default) | 'paceline'
  mode: ChaingangMode;
  intensity: ChaingangIntensity;
  pacelineOrder?: TeamOrder; // Active Training Paceline effort preset ('warmup' | 'work' | 'sit-in' | 'chase' | 'break')
  pullTimerSec?: number; // Seconds current front rider has pulled in Training Paceline mode
  pullDurationSec?: number; // Adjustable pull duration target (15s..120s) in Training Paceline mode
  pullLeaderId?: string; // Current front rider ID tracked for pullTimerSec resets
  targetPctCpOverride?: number; // Optional Bot ERG base %CP override for slope-invariant AI road-captain pacing
  cruiseSpeedMps: number;
  halfWheelTimerSec: number;
  halfWheelActive: boolean;
  playerCue: ChaingangCue;
  smoothnessScore: number; // 0..100
  rotationCount: number;
  regroupActive: boolean;
  splitTimerSec: number;
  regroupOrderIds?: string[];
  regroupAligned?: boolean;
  playerRegroupStatus?: ChaingangPlayerRegroupStatus | null;
}

export interface GroupRideSelection {
  division?: TourDivision;
  teamName: string;
  playerRiderId: string;
  riderIds: string[]; // 1..N ProRiderDefinition IDs from the chosen squad
  trainingStyle?: TrainingStyle;
  chaingangIntensity?: ChaingangIntensity;
}

export interface DifficultyConfig {
  level: DifficultyLevel;
  name: string;
  badge: string;
  description: string;
  aiDrainMultiplier: number; // 1.10 for Easy (+10% AI drain), 1.0 for Normal (parity), 0.90 for Hard (-10% AI drain), 0.80 for Expert (-20% AI drain)
}

export const DIFFICULTY_PRESETS: Record<DifficultyLevel, DifficultyConfig> = {
  easy: {
    level: 'easy',
    name: 'Easy',
    badge: 'CASUAL',
    description: "AI riders drain W' balance and glycogen 10% faster than you. Great for learning drafting, pacing, and basic pacelines.",
    aiDrainMultiplier: 1.10,
  },
  normal: {
    level: 'normal',
    name: 'Normal',
    badge: 'PRO PARITY',
    description: "Equal physiological drain for both AI and player (1.0x). Fair, authentic tactical racing.",
    aiDrainMultiplier: 1.0,
  },
  hard: {
    level: 'hard',
    name: 'Hard',
    badge: 'CONTENDER',
    description: "AI riders drain W' balance and glycogen 10% slower than you. Requires tight drafting discipline and tactical timing.",
    aiDrainMultiplier: 0.90,
  },
  expert: {
    level: 'expert',
    name: 'Expert',
    badge: 'LEGEND',
    description: "AI riders drain W' balance and glycogen 20% slower than you. Ruthless attacks, deep stamina, and ferocious pacing.",
    aiDrainMultiplier: 0.80,
  },
};

export type StageRaceJerseyType = 'gc' | 'sprint' | 'kom';

export type PacelineRotationState =
  | 'WORKING_LINE'
  | 'SWINGING_OFF'
  | 'DROPPING_BACK'
  | 'REJOINING';

export type PacelineRotationMode = 'SINGLE_PACELINE' | 'THROUGH_AND_OFF';

export type RiderPacelineState =
  | 'PULLING'
  | 'SWINGING_OFF'
  | 'DRIFTING_BACK'
  | 'REJOINING'
  | 'DRAFTING'
  | 'SITTING_IN'
  | 'MOVING_UP'
  | 'CHASING'
  | 'ATTACKING'
  | 'SOLO';

export type PacelineQueueType = 'working' | 'sit-in' | 'dropping' | null;

export interface RiderState {
  id: string;
  name: string;
  bib: number;
  isPlayer: boolean;
  archetype: RiderArchetype;
  phenotype?: string;    // Single pro phenotype e.g. 'All-Rounder', 'Climber', 'Sprinter', 'Puncheur', 'Rouleur', 'Domestique'
  team?: string;         // WorldTour team e.g. 'UAE Team Emirates XRG'
  nationality?: string;  // IOC 3-letter code e.g. 'SLO', 'BEL'
  jerseyColor: string;
  accentColor: string;
  helmetColor: string;
  skinTone: string;

  // Physiological specifications
  weightKg: number;      // Body weight (e.g. 68 kg)
  heightCm?: number;     // Rider height in cm (e.g. 178 cm)
  bikeWeightKg: number;  // Bike + bottles + kit (e.g. 8.2 kg)
  criticalPower: number; // CP in Watts (aerobic threshold)
  baseCriticalPower?: number; // Unmodified base CP in Watts before Season fatigue penalty (max -8%)
  wPrimeMax: number;     // W' in Joules (anaerobic capacity, e.g. 22500 J)
  baseWPrimeMax?: number;// Unmodified base W' max in Joules before Season fatigue penalty (max -30%)
  seasonFatigue?: number;// Persistent Season Mode fatigue score (0 to 100, default 0)
  startingGlycogenPct?: number; // Starting glycogen tank fraction (0.80 to 1.00, default 1.00)
  isSeasonFatigued?: boolean; // True when rider entered this race day with seasonFatigue > 0
  cdaBase: number;       // Hardcoded base aerodynamic drag area (e.g. 0.267 m^2)
  maxSprintPower: number;// Peak explosive sprint power (e.g. 950 - 1900 W)
  baseMaxSprintPower?: number; // Unmodified base max sprint power in Watts before Season fatigue penalty (max -20%)
  glycogenMultiplier?: number;// Always 1.0 (phenotype bonuses removed)
  rating?: number;       // Rider rating: (compoundScore / 42 [or 32 Women]) + (0.285 - cda) * 100
  compoundScore?: number;// 5-min compound score: (5minWatts^2) / weightKg
  fiveMinutePower?: number;// Maximal 5-min power: CP + (W' / 300)
  cdaReductionPercent?: number;// Always 0 (phenotype aero bonuses removed; CdA is hardcoded per rider)
  ratingBonus?: number;  // Always 0 (phenotype bonuses removed)
  isRival?: boolean;     // True if selected as close-ability rival to player

  // Live race telemetry
  distance: number;       // In meters along track
  speed: number;          // In m/s
  power: number;          // In Watts
  cadence: number;        // In RPM
  wPrimeBal: number;      // Current remaining W' in Joules
  totalWPrimeBurned?: number; // Cumulative W' expended (Joules) across the entire stage/race
  glycogenPercent: number;// 0 - 100%
  heartRate: number;      // Estimated BPM
  posture: AeroPosture;
  controlMode: 'tactical' | 'manual';
  targetRole: TacticalRole;
  targetPower: number;    // Desired wattage
  draftBenefit: number;   // 0.0 - 0.78 (fraction of aero drag reduced in 3D slipstream)
  currentGradient: number;// Grade (-0.12 to 0.15)
  currentCrr?: number;    // Live surface rolling resistance (tarmac/sterrato/cobbles)
  packFeatherBrakeDecelMps2?: number; // Subtle lane-holding in-draft brake feather (0..0.8 m/s^2)
  packAirBrakeIntensity?: number; // Transient 0..1 Stage 1/2 freewheel/chest air-brake intensity for coasting visuals
  isBonked: boolean;      // True if W' depleted or glycogen empty
  bonkTimer: number;      // Cooldown timer in seconds when blown up

  // Tactics & pacing plan
  pullTimer: number;      // Time spent on front of current group
  fatigueIndex: number;   // Cumulative fatigue multiplier
  gelsRemaining: number;  // Legacy/synced count of energy gels available (0 to 2, starts at 2, refilled at Feed Stations)
  gels?: number;          // Integer (0 to 2), initialized to 2 at the start of every stage/race
  maxGels?: number;       // Pocket capacity cap (2)
  activeGelRemaining?: number; // Float (0.0 to 0.12), unabsorbed glycogen percentage fraction still in the rider's gut
  gelAbsorptionDurationSec?: number; // 900 seconds (15 minutes of race time for a full 12% gel)
  gelCooldown: number;    // Legacy cooldown field (kept at 0 under activeGelRemaining gut-cap model)
  nextFeedStationIndex?: number; // Index of the next upcoming Feed Station milestone on the course
  harmony: number;        // 0 - 100 cooperation / group harmony metric
  attackCooldown?: number;// Cooldown timer in seconds before rider can launch a new attack
  attackCommitTimer?: number;// Remaining seconds of minimum attack commitment before evaluating breakaway settlement
  lastAttackAnnounceSec?: number;// Race elapsed seconds when this rider last announced an attack
  groupRideSplitTimerSec?: number;// Accumulated seconds while training ride has >1 active group
  groupRideRegroupActive?: boolean;// True when >30s split activates Z1/Z4 regroup mode
  roleCooldown?: number;  // Cooldown timer in seconds before switching between 'pull' and 'draft'
  chaseCommitTimer?: number;// Remaining seconds of minimum chase commitment (10s default)
  chaseCooldown?: number; // Brief cooldown after finishing/aborting a chase to prevent vibrational toggling
  harmonyBadgeCooldown?: number; // Cooldown timer in seconds preventing persistent harmony badge re-pops in non-team races
  failedAttackCount?: number; // Number of consecutive failed/caught attacks
  teamRole?: StageRaceTeamRole; // Role in Team Race / Stage Race mode
  teamTarget?: CompetitionTarget; // Competition focus ('gc' | 'kom' | 'sprint') for Leaders
  stageJob?: StageJob; // Assigned stage/race tactical job (hidden on AI teams)
  teamStageGoal?: TeamStageGoal; // Resolved team-level objective for this race/stage
  isOneDayRace?: boolean; // True on single-day races / World Championships where GC/KOM/Sprint stage classifications do not apply
  preBreakStageJob?: StageJob; // Saved pre-stage job restored when a Command 4 breakaway rider is caught by the leader's group
  playerOrderedBreakaway?: boolean; // True while committed to a player-dispatched Command 4 breakaway
  playerOrderedBreakawayHasSeparated?: boolean; // True once the Command 4 rider has broken into a group ahead of the leader's group
  gcRank?: number; // 1-based GC standing rank before/during stage
  komRank?: number; // 1-based KOM standing rank before/during stage
  sprintRank?: number; // 1-based Sprint standing rank before/during stage
  activeJersey?: StageRaceJerseyType; // Classification jersey worn on the road during Stage 2+ ('gc' = Yellow, 'sprint' = Green, 'kom' = Red)
  activeJerseyDelegated?: boolean; // True when worn via pro-cycling pass-down from a multi-jersey leader
  isUserTeam?: boolean; // True for all riders on the player's managed squad
  raceMode?: 'grand-tour' | 'rivals' | 'random' | 'team' | 'group-ride' | 'world-championships' | 'national-championships'; // Active race mode
  isTeamAttacker?: boolean; // Designated AI domestique who launches 1-2 opportunistic attacks
  teamAttacksRemaining?: number; // Number of opportunistic attacks remaining
  followTargetId?: string | null; // Target rider ID to follow (in bunch sprint, chase, or attack bridge)
  sprintReactionRolled?: boolean; // Whether AI sprinter already rolled 50/50 early sprint response
  sprintReactionDelay?: number; // Remaining 1-3s reaction delay before launching early sprint
  attackReactionDelay?: number; // Remaining 1-3s reaction delay before following an attack
  sprintElapsedSeconds?: number; // Elapsed seconds in current final-1km sprint effort
  isRecoveringWPrime?: boolean; // True when <20% W' outside final 1.5km until W' recovers to >=30%
  isPullOrderRecovering?: boolean; // True during Team Order 'Lead Out' when <20% W' until >=30% W'
  isMovingUp?: boolean; // True when player/rider is accelerating inside the group without an off-front attack gap
  wasInGroup1?: boolean; // True once rider has been positioned in Group 1 during the race
  outsideGroup1Seconds?: number; // Accumulated seconds spent outside Group 1
  gcTimeGapSeconds?: number; // Pre-stage GC deficit in seconds relative to race leader
  groupPosition?: number; // 1-based position number within current PelotonGroup (1 = frontmost)
  prevGroupId?: string; // Previous simulation tick PelotonGroup ID for pass-based attack detection
  prevGroupPosition?: number; // Previous tick 1-based group position number
  attackReactionTargetId?: string; // Primary attacker ID this rider is jumping/chasing to follow (prevents chain reactions)
  passedAttackCooldowns?: Record<string, number>; // Per-attacker pass cooldown seconds to prevent micro-oscillation re-triggers
  frontAttackProcessed?: boolean; // True once a Position-1 primary attack has been evaluated by immediate wheel followers
  contestingBannerId?: string; // ID of the intermediate Sprint or KOM banner the rider is actively sprinting for
  contestingBannerDistanceMeters?: number; // Exact course distance in meters of the banner being contested
  contestingBannerType?: 'sprint' | 'kom'; // Type of the intermediate banner being contested
  postBannerDriftRemainingSec?: number; // Remaining seconds of post-banner sit-up drift back into the group
  manualOrderTimer?: number; // Remaining race-clock seconds holding player order after switch-off (up to 300s)
  manualOrderArmed?: boolean; // True once player issues an explicit role/power/follow order while controlling rider
  isTrainerControlled?: boolean; // True when controlled by real/virtual smart trainer power scaling
  realTrainerWatts?: number; // Instantaneous unscaled human watts from BLE trainer or virtual trainer input
  hudRealTrainerWatts3s?: number; // 3-second rolling display-only real watts for HUD readability (does not delay physics)
  hudProWatts3s?: number; // 3-second rolling display-only scaled Pro watts for HUD readability (does not delay physics)
  aboveCpKjBurned?: number; // Cumulative real kilojoules expended above user CP during ride

  // Finish line & live timing mat status
  liveTimeGapSec?: number; // Exact virtual timing mat gap behind race leader (seconds)
  hasFinished?: boolean;
  finishTime?: number;     // Sub-frame interpolated elapsed seconds when crossing finish line
  officialGCTime?: number; // Official UCI GC finish time in seconds
  finishRank?: number;     // 1 to N finish placing
  finishDeltaText?: string;// "+0:14", "s.t.", or "Winner"

  // Visual & spatial 3D state
  pedalAngle: number;     // 0 to 2*PI for leg animation
  lane3dM: number;        // Physical 3D lateral position in meters from road center ([-3.15, +3.15])
  laneVel3dMps?: number;  // Physical 3D lateral velocity (m/s) written back by PackPositioning3D
  dist3dM?: number;       // Physical 3D longitudinal position in meters (smoothBaseDistM + visualDistOffsetM)
  lastAccelMps2?: number; // Instantaneous longitudinal acceleration from last physics step (m/s^2)
  isCornerCoasting?: boolean; // True while 3D tight-cornering animation has parked cranks and paused pedaling (0W cutoff)
  cornerExitBoostTimerSec?: number; // Remaining seconds of fast neuromuscular ramp rate after corner exit
  cornerInTurnArmed?: boolean; // True while braking/coasting/leaning inside a turn awaiting exit acceleration
  cornerPreEntrySpeedMps?: number; // Rolling pre-corner entry speed (m/s) captured before corner slowdown
  cornerMinSpeedMps?: number; // Minimum speed (m/s) reached inside the current armed turn
  cornerPeakLatAccelMps2?: number; // Peak lateral cornering acceleration (m/s^2) in the current armed turn
  cornerExitSurgeTimerSec?: number; // Remaining seconds of active post-corner acceleration surge
  cornerExitTargetSpeedMps?: number; // Target exit speed (m/s) the rider accelerates back toward out of a turn
  isBraking?: boolean; // True when corner/traffic/manual braking envelope is actively decelerating the rider
  brakeIntensity?: number; // 0..1 progressive feathered braking intensity
  isManualBraking?: boolean; // True while player is holding B for manual feathered brakes
  manualBrakeLevel?: number; // 0..1 normalized progressive manual feathered brake gauge level
  effectiveCurvatureRadPerM?: number; // Rider's realized line-adjusted signed curvature κ_eff at current station (rad/m)
  effectiveCurvatureAheadRadPerM?: number; // Rider's realized line-adjusted signed curvature ~12m ahead (rad/m)
  cornerLineQuality?: number; // 0..1 alignment with optimal minimum-curvature racing line (penalized when boxed in)
  isWheelLocked3D?: boolean; // True when rider is softly locked/blocked on a leader wheel in 3D mode
  wheelLockLeaderId?: string | null; // Leader rider ID whose wheel this rider is softly locked onto in 3D mode
  wheelLockGapM?: number; // Live wheel-to-wheel open gap in meters behind wheelLockLeaderId
  wheelLockDwellSec?: number; // Continuous dwell time (s) locked onto current wheelLockLeaderId for switch hysteresis
  wheelLockBreakoutTimer?: number; // Remaining seconds of breakout release cooldown after surging past threshold
  wheelLockSurgeTimer?: number; // Sustained surge accumulator (seconds) above acceleration-delta breakout threshold
  draftLeaderId?: string | null; // Active 3D draft-seeking leader ID synced back from PackPositioning3D
  protectTargetKey?: string | null; // Resolved protecting domestique ID ahead of an eligible leader (synced from PackPositioning3D)
  pilotedLeaderId?: string | null; // Explicit [5] Pilot target leader ID currently locked onto human domestique's wheel
  pilotedByRiderId?: string | null; // Explicit [5] Pilot domestique ID currently piloting this team leader
  careerProtectedLeaderId?: string | null; // Explicit Career Mode protected leader rider ID for human domestique steering
  activeDomestiqueDsOrderId?: string | null; // Live DomestiqueDsOrder id for human domestique leader-seeking eligibility
  careerFreeRoleUnlocked?: boolean; // True once Career Mode Earned Free Role is unlocked (suppresses escort steering)
  desiredPowerWatts?: number; // Unthrottled desired effort (Watts) before Blocked Power Governor clamping
  unclampedPowerWatts?: number; // Pre-governor ramped power tracked separately from governed applied watts
  physioPowerWatts?: number; // Effective physiological wattage charged to W' / metabolism after blocked/braking/speed-cap parity
  isBlockedPowerGoverned?: boolean; // True while boxed in inside a forward blocker cone and throttled down in the draft
  isBoxedIn?: boolean; // True while human player is speed-governed/boxed in with no open passing escape
  blockedByRiderId?: string | null; // ID of active forward-cone blocker throttling applied power
  trafficPushTaxWatts?: number; // Extra aerodynamic/filtering wattage sacrificed while pushing through a tight peloton seam
  wasSpeedCappedByLock?: boolean; // Set by post-physics 3D wheel-lock when speed was clamped (caps physioPowerWatts only, never stepPhysics power)
  speedCapMatchWatts?: number; // Required watts to match speed-capping wheel-lock leader (used for physioPowerWatts parity)
  surgeSlipSurplusSec?: number; // Sustained surplus-watts accumulator before Surge-to-Slip engages
  surgeSlipSide?: -1 | 0 | 1; // Committed lateral escape direction for human Surge-to-Slip
  surgeSlipTimerSec?: number; // Hysteresis commitment timer for Surge-to-Slip
  surgeSlipBlockerId?: string | null; // Blocker ID being bypassed by Surge-to-Slip
  blockedDurationSec?: number; // Continuous simDt seconds an active-duty rider has been stalled behind traffic
  isActiveDutyDomestique?: boolean; // True when AI rider is executing an active team/pull/chase/protect/lead-out duty
  isHoldingLeaderNose?: boolean; // True when a `protect-*` rider is cleanly seated on the leader's nose ([1.2m..4.0m] ahead)
  activeDutyFilterActive?: boolean; // True once blockedDurationSec crosses urgency threshold to override to outside passing lane
  activeDutyFilterSide?: -1 | 0 | 1; // Committed outside-passing side for active-duty domestique (anti-ping-pong)
  activeDutyFilterCommitSec?: number; // Minimum commitment timer before active-duty filtering side may release/flip
  activeDutyFilterBlockerId?: string | null; // Original blocker ID that active-duty rider must clear ahead of
  activeDutyFilterStaggerIdx?: number; // 0 = outside rail, 1 = staggered inward rail to prevent multi-domestique jamming
  tetheredTeammateId?: string | null; // Generalized teammate wheel-tether target ID for human player outside Sprint Train
  tetheredTeammateName?: string | null; // Cached teammate name for compact HUD indicator
  tetherCooldownTeammateId?: string | null; // Teammate ID on re-acquire cooldown after manual Left/Right release
  tetherReacquireCooldownSec?: number; // Remaining seconds (0.75s once back on Center) before re-acquiring same teammate
  racePhaseTension?: number; // Continuous [0..1] race phase tension (0 = calm early race, 1 = choke/high-pace/final-5km)
  positioningUrgency?: number; // Continuous [0..1] key-moment positioning urgency (climbs, cobbles, banners, final 10km only — never raw flat speed)
  distanceRemainingM?: number; // Synced distance remaining to finish line (m) for open-lane vs final-sprint lane rules
  recentCornerBrakeSec?: number; // Remaining corner-exit window (s) after cornering braking to prevent double-penalizing accordion drag
  recentCornerBrakePeak?: number; // Peak corner brakeIntensity (0..1) during current corner-exit window
  accordionSurgeDragMultiplier?: number; // Symmetric rear-of-pack surge aero multiplier (1.0 .. 1.06) during accelerations
  packEnvMinM?: number; // Synced 3D sheltered pack band minimum lateral bound (m)
  packEnvMaxM?: number; // Synced 3D sheltered pack band maximum lateral bound (m)
  isInOutsideWind?: boolean; // True when riding outside the sheltered pack band in the exposed passing lane
  cruisingMoveUpActive?: boolean; // Hysteresis flag: true when a cruising leader is unhappy with pack rank and deliberately moving up
  windSlotEaseBackActive?: boolean; // Synced from 3D wind survey: exposed rider blocked laterally eases back slightly to tuck into a pocket behind
  wheelClearEaseActive?: boolean; // Synced from 3D right-of-way gate: rear AI eases off slightly to clear an established wheel ahead before steering laterally out
  pacelineLaneTargetM?: number; // Authoritative still-air lateral lane target in meters from road center
  pacelinePhase?: 'pulling' | 'rotating-off' | 'following' | 'solo';
  pacelineState?: RiderPacelineState; // Authoritative 7-state Still-Air Paceline Coordinator state
  pacelineQueueType?: PacelineQueueType; // Coordinator queue membership ('working' | 'sit-in' | 'dropping' | null)
  pacelineQueueIndex?: number; // 0-based index inside workingQueue or sitInQueue (-1 when dropping/detached)
  pacelineFollowRiderId?: string | null; // Explicit wheel-ahead rider ID assigned by Still-Air Paceline Coordinator
  pacelineTargetSpeedMps?: number; // Authoritative coordinator target longitudinal speed (m/s)
  pacelineAheadCrackedSec?: number; // Consecutive seconds direct wheel ahead has been cracking (< target speed)
  pacelinePlayerEaseSec?: number; // Consecutive seconds front player has eased off to trigger smooth handoff
  pacelinePlayerDeclinedPulls?: number; // Consecutive pulls declined by human player
  pacelineRotationState?: PacelineRotationState; // Explicit 4-state paceline rotation FSM
  pacelineWorkingLane3dM?: number; // Locked 3D working-line lateral anchor (meters from road center)
  rotatingTimer?: number; // Elapsed seconds spent rotating off (emergency stuck failsafe only; completion is position-driven)
  playerRotateOffTimer?: number; // Legacy optional timer (kept at 0; rotate-off completes by position behind last working wheel)
  rotateOffTargetRiderId?: string | null; // Target working wheel (or tail wheel) the rider is dropping back behind
  rotateOffInitialGapMeters?: number; // Initial meters to drop back when rotate-off started for progress tracking
  rotateOffStage?: 'swing-out' | 'braking' | 'matching' | 'tucking' | null; // Live stage of position-based wide rotate-off
  rotateOffSide?: -1 | 0 | 1; // Latched peel-off side (-1 left, +1 right) away from wind / opposite working line
  // Chaingang Mode ("through-and-off" double paceline) live conveyor state
  chaingangPhase?: ChaingangPhase;
  chaingangSlot?: number;
  chaingangLaneTargetM?: number; // +0.55m (right advancing) | -0.55m (left recovering)
  escortLaneTargetM?: number | null; // Optional lateral target offset (m) during Career Companion Escort workouts
  botErgRacePackMode?: boolean; // When true on Career Z2 rides, disables locked paceline/Chaingang lanes for free-flowing race pack pacing
  botErgTargetPctCp?: number; // Modulated cruise %CP target for front/wind-facing AI riders in Bot ERG race pack mode
  botErgClockSec?: number; // Elapsed ride clock (s) driving smooth front road-captain rotation in Bot ERG race pack mode
  botErgTargetDepthM?: number; // Smoothed target longitudinal depth (m) behind pack front in Bot ERG race pack mode
  chaingangBottomGraceTimerSec?: number; // 2.0s extended draft-tail grace window at CROSSING_BOTTOM
  chaingangHalfWheelWarned?: boolean;
  chaingangCruiseSpeedMps?: number;
  // Dynamic race formation read-only mirror (small/medium race groups; zero lane3dM side effects)
  raceFormationMode?: RaceFormationMode;
  raceFormationBucket?: 'working' | 'tail_pocket' | 'detached';
  raceFormationPhase?: RaceFormationRiderDirective['phase'];
  raceFormationLaneOffsetM?: number | null;
  raceFormationFollowRiderId?: string | null;
  raceFormationSpeedDeltaMps?: number;
  playerLaneSide?: PlayerLaneSide | null; // Tactical road-side bias ('left' | 'right' | null = center/normal AI steering)
  playerLaneSideTimer?: number; // Remaining seconds before playerLaneSide defaults back to center (45s max)
  // WorldTour Sprint Train live tactical state (final 5-10km)
  isProtectedSprinter?: boolean; // Designated team Protected Sprinter for sprint finishes
  leadOutOrder?: number; // 1 = final pilot fish directly ahead of sprinter, 2 = penultimate, etc.
  includeInSprintTrain?: boolean; // Pre-race tactical opt-in (false = excluded from sprint train even if in sprinter's group)
  sprintTrainStatus?: SprintTrainRiderStatus;
  sprintTrainPhase?: SprintTrainPhase | null;
  sprintTrainMode?: SprintTrainMode | null;
  sprintTrainTeam?: string | null;
  sprintTrainLaneIndex?: number | null;
  sprintTrainLaneNormX?: number | null; // -1..+1 normalized road lane anchor
  sprintTrainSlotIndex?: number | null; // 0 = front puller, N = Protected Sprinter, N+1 = wheel-surfer
  sprintTrainSlotCount?: number;
  sprintTrainAnchorZ?: number | null;
  sprintTrainTargetZ?: number | null;
  sprintTrainPeelSide?: -1 | 0 | 1; // Lateral peel-off direction away from laneX toward nearest road edge
  sprintTrainPeelTimer?: number; // Remaining seconds of clean peel-off swing
  sprintTrainFullGas?: boolean; // True when current slot 0 puller is actively pulling in PULLING phase
  sprintTrainMicroSurgeTimer?: number; // Remaining seconds (1-2s) of automatic 120-130% CP wheel-lock micro-surge
  sprintTrainSurfTargetTeam?: string | null; // Rival train team name targeted by solo WHEEL_SURFING sprinter
  sprintTrainFilterSide?: -1 | 0 | 1; // Outside-gutter filtering direction during FORMING_TRAIN when blocked
  sprintTrainAnchorId?: string | null; // Rider ID of this train's anchor (human / Protected Sprinter / GC leader)
  sprintTrainPilotAvoiding?: boolean; // True while slot-0 dynamic snake pilot is actively steering around a blocker ahead
  // Multi-Team Peloton Chase Coalition live tactical state
  chaseStatus?: ChaseRiderStatus;
  chaseSlotIndex?: number | null; // 0 = active front chaser, 1..N-1 = chase paceline draft rotation
  chaseLaneNormX?: number | null; // Normalized lateral anchor of active chase paceline
  chaseFilterSide?: -1 | 0 | 1; // Outside-filtering gutter direction (-1 left, +1 right) when moving up from pack
  chasePeelSide?: -1 | 0 | 1; // Lateral peel-off direction away from chase paceline after pull ends
  chasePeelTimer?: number; // Brief peel-off power-drop timer before slotting into paceline rear or pack
  chasePullElapsedSec?: number; // Seconds spent pulling at slot 0 during current turn
  chasePullTargetSec?: number; // Target pull duration (30-90s in Phase 2) before rotating off
  chasePanicSpent?: boolean; // True once chaser burned W' to 10-15% in Phase 3 Panic and dropped back into pack
  breakawayCoopChoice?: BreakawayCoopChoice; // Explicit player cooperation stance ('pull' | 'sit-in') in 2–6 rider breakaways
  playerPullInZoneSeconds?: number; // Seconds spent inside target wattage zone during current pull
  playerPullTotalSeconds?: number; // Total seconds elapsed during current pull for in-zone mini-game score
  statusEmoji: string | null;
  statusEmojiTimer: number;
  emojiCooldowns?: Record<string, number>;
  lastBadgeRole?: TacticalRole;
  lastBadgeEmoji?: string | null;
  recentSpeech: string | null;
  recentSpeechTimer: number;
}

export interface RaceFinisher {
  riderId: string;
  rank: number;
  name: string;
  lastName: string;
  team: string;
  nationality: string;
  jerseyColor: string;
  finishTimeSec: number;
  officialGCTime?: number;  // Official UCI same-time GC finish time in seconds
  gcFinishTimeSec?: number; // Alias for officialGCTime used by tour GC accumulation
  isSameTime?: boolean;     // True when assigned same time ("s.t.") under UCI rules
  deltaSeconds: number;
  deltaText: string;
  isPlayer: boolean;
  isUserTeam?: boolean;
  phenotype?: string;
  criticalPower?: number;
  weightKg?: number;
  heightCm?: number;
}

export type SceneryBiomeId =
  | 'alpine'
  | 'northern-classics'
  | 'french-countryside'
  | 'tuscany'
  | 'mediterranean'
  | 'arid'
  | 'desert'
  | 'east-asia'
  | 'nordic'
  | 'city';

export type SceneryPresetId =
  | SceneryBiomeId
  | 'alpine-foothills'
  | 'front-range'
  | 'ardennes';

export type RoadsideTextureId =
  | 'classic'
  | 'alpine'
  | 'ardennes'
  | 'roubaix'
  | 'strade'
  | 'coastal'
  | 'kyushu'
  | 'gyeongnam'
  | 'croatia'
  | 'poyang'
  | 'poland'
  | 'france'
  | 'arid'
  | 'middleeast';

export type LegacyRouteTheme =
  | 'classic'
  | 'coastal'
  | 'roubaix'
  | 'strade'
  | 'kyushu'
  | 'gyeongnam'
  | 'croatia'
  | 'poyang'
  | 'poland'
  | 'france'
  | 'middleeast';

export type RouteTheme = SceneryPresetId | LegacyRouteTheme;

export interface CourseSector {
  id: string;
  name: string;
  startKm: number;
  endKm: number;
  category?: 'cat4' | 'cat3' | 'cat2' | 'cat1' | 'hc' | 'sprint' | 'feedzone';
  description: string;
  avgGradient: number;
  maxGradient: number;
  terrainStyle?: 'steady' | 'undulated';
  undulationFrequency?: number; // cycles per km (e.g. 1.5 to 5.0)
  undulationAmplitude?: number; // vertical relief in meters (+/- 5m to 25m)
  seed?: number;                // procedural noise seed for unique hill patterns
  theme?: RouteTheme;           // visual environment override for sector
  roadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou'; // surface physics & visual texture
  lengthKm?: number;            // sector length in km
}

export type BannerType = 'kom' | 'sprint';
export type KomCategory = 'hc' | 'cat1' | 'cat2' | 'cat3' | 'cat4';
export type FinishPointsType = 'sprint' | 'kom' | 'neither';

export interface CourseBanner {
  id: string;
  type: BannerType;
  distanceKm: number;
  name: string;
  category?: KomCategory; // Required when type === 'kom'
}

export interface GeoCoord {
  lat: number;
  lon: number;
}

export interface GpxTrackPoint {
  lat: number;
  lon: number;
  ele: number;
  cumulativeDistanceMeters: number;
}

export type UrbanZoneDensity = 'village' | 'town' | 'city';

export interface UrbanZone {
  startM: number;
  endM: number;
  density: UrbanZoneDensity;
  name?: string;
}

export type RaceClassification = 'stage-race' | 'classic';

export interface CourseRoute {
  id: string;
  name: string;
  description: string;
  totalDistanceKm: number;
  totalAscentMeters: number;
  maxGradient: number;
  sectors: CourseSector[];
  isCustom?: boolean;
  sourceOrigin?: 'github' | 'upload' | 'preset' | 'saved';
  updatedAt?: number;
  theme?: RouteTheme;           // default route visual environment
  /** Optional manual override for preserved Roadside Texture ID */
  roadsideTextureOverride?: RoadsideTextureId;
  feedStationsKm?: number[];    // Optional explicit feed station positions in km (sorted ascending)
  banners?: CourseBanner[];     // Placed KOM & Intermediate Sprint banners
  urbanZones?: UrbanZone[];     // Optional populated stretches along the route (meters)
  geoPoints?: [number, number][]; // Downsampled [lat, lon] spine (~every 250m) for terrain sampling
  finishPointsType?: FinishPointsType; // Points awarded at stage finish ('sprint' | 'kom' | 'neither')
  finishKomCategory?: KomCategory; // Category used when finishPointsType === 'kom'
  gpxUrl?: string;
  isGpxDefault?: boolean;
  startLocation?: string;
  finishLocation?: string;
  finishFeature?: string;       // Named mountain pass or summit at finish (when applicable)
  finishElevationM?: number;
  isSummitFinish?: boolean;
  raceClassification?: RaceClassification;
  uciCategory?: UciRaceCategory;
  stageNumber?: number;
  raceSeriesName?: string;
  startCoord?: GeoCoord;
  finishCoord?: GeoCoord;
  isLoop?: boolean;              // True when GPX start & finish coordinates form a closed loop
  loopGapMeters?: number;        // Great-circle gap between start & finish coords in meters
  lapCount?: number;             // Number of laps configured (>= 1)
  singleLapDistanceKm?: number;  // Distance of a single lap in km
  gpxTrackPoints?: GpxTrackPoint[];
  gpxProfile?: {
    smoothingWindowMeters: number; // 300m
    sampleStepMeters: number;      // e.g. 25m or 50m
    points: Array<{
      distanceKm: number;
      rawElevationM: number;
      smoothedElevationM: number;
      gradient: number;
    }>;
  };
  structureSpans?: RouteStructureSpan[];
}

export interface RouteStructureSpan {
  type: 'bridge' | 'tunnel';
  startM: number;
  endM: number;
  source: 'osm' | 'heuristic';
}

export interface StageRaceStage {
  id: string;
  stageNumber: number;
  name: string;
  subtitle?: string;
  gpxUrl?: string;
  localGpxPath?: string;
  startLocation?: string;
  finishLocation?: string;
  finishFeature?: string;
  finishElevationM?: number;
  isSummitFinish?: boolean;
  route: CourseRoute | null;
}

export interface StageRaceDefinition {
  id: string;
  name: string;
  description: string;
  badgeEmoji?: string;
  uciCategory?: UciRaceCategory;
  stages: StageRaceStage[];
  isCustom?: boolean;
  updatedAt?: number;
}

export interface BannerCrossingRecord {
  bannerId: string;
  bannerName: string;
  bannerType: BannerType;
  category?: KomCategory;
  distanceKm: number;
  riderOrderIds: string[];
}

export interface TourLockedRiderDef {
  id: string;
  proId: string;
  name: string;
  bib: number;
  isPlayer: boolean;
  archetype: RiderArchetype;
  phenotype?: string;
  team?: string;
  nationality?: string;
  jerseyColor: string;
  accentColor: string;
  helmetColor: string;
  skinTone: string;
  weightKg: number;
  heightCm?: number;
  bikeWeightKg: number;
  criticalPower: number;
  baseCriticalPower?: number;
  wPrimeMax: number;
  baseWPrimeMax?: number;
  seasonFatigue?: number;
  startingGlycogenPct?: number;
  isSeasonFatigued?: boolean;
  cdaBase: number;
  maxSprintPower: number;
  baseMaxSprintPower?: number;
  glycogenMultiplier?: number;
  rating?: number;
  compoundScore?: number;
  fiveMinutePower?: number;
  cdaReductionPercent?: number;
  ratingBonus?: number;
  isRival?: boolean;
  isUserTeam?: boolean;
  teamRole?: StageRaceTeamRole;
  teamTarget?: CompetitionTarget;
  isTeamAttacker?: boolean;
  teamAttacksRemaining?: number;
}

export interface RiderTourStats {
  riderId: string;
  proId?: string;
  riderName: string;
  bib: number;
  team: string;
  nationality: string;
  jerseyColor: string;
  isPlayer: boolean;
  isUserTeam?: boolean;
  teamRole?: StageRaceTeamRole;
  teamTarget?: CompetitionTarget;
  rating?: number;
  phenotype?: string;
  stageTimeSumSec: number;
  bonusSeconds: number;
  netGcTimeSec: number;
  komPoints: number;
  sprintPoints: number;
  stageRanks: number[];
  lastGlycogenPercent: number;
  currentGlycogenPercent?: number;
  startingGlycogenPct?: number;
  lastTotalWPrimeBurned?: number;
  lastStageLoad?: number;
  seasonFatigue?: number;
}

export interface TourStageResult {
  stageNumber: number;
  stageName: string;
  stageDistanceKm: number;
  winnerId: string;
  winnerName: string;
  winnerTeam: string;
  finishers: RaceFinisher[];
  bannerCrossings: BannerCrossingRecord[];
  playerRank: number;
  playerTimeSec: number;
  playerDeltaText: string;
  finishPointsType?: FinishPointsType;
  finishKomCategory?: KomCategory;
}

export interface MidStageRiderSnapshot {
  id: string;
  distance: number;
  speed: number;
  power: number;
  cadence: number;
  wPrimeBal: number;
  totalWPrimeBurned?: number;
  glycogenPercent: number;
  heartRate: number;
  posture: AeroPosture;
  controlMode: 'tactical' | 'manual';
  targetRole: TacticalRole;
  targetPower: number;
  draftBenefit: number;
  currentGradient: number;
  isBonked: boolean;
  bonkTimer: number;
  pullTimer: number;
  fatigueIndex: number;
  gelsRemaining: number;
  gels?: number;
  maxGels?: number;
  activeGelRemaining?: number;
  gelAbsorptionDurationSec?: number;
  gelCooldown: number;
  nextFeedStationIndex?: number;
  harmony: number;
  attackCooldown?: number;
  roleCooldown?: number;
  chaseCommitTimer?: number;
  chaseCooldown?: number;
  failedAttackCount?: number;
  teamAttacksRemaining?: number;
  followTargetId?: string | null;
  sprintReactionRolled?: boolean;
  sprintReactionDelay?: number;
  attackReactionDelay?: number;
  sprintElapsedSeconds?: number;
  isRecoveringWPrime?: boolean;
  isPullOrderRecovering?: boolean;
  wasInGroup1?: boolean;
  outsideGroup1Seconds?: number;
  gcTimeGapSeconds?: number;
  manualOrderTimer?: number;
  manualOrderArmed?: boolean;
  hasFinished?: boolean;
  finishTime?: number;
  finishRank?: number;
  finishDeltaText?: string;
  pedalAngle: number;
  lane3dM: number;
  pacelineLaneTargetM?: number;
  pacelinePhase?: 'pulling' | 'rotating-off' | 'following' | 'solo';
  pacelineRotationState?: PacelineRotationState;
  rotatingTimer?: number;
  stageJob?: StageJob;
  preBreakStageJob?: StageJob;
  playerOrderedBreakaway?: boolean;
  playerOrderedBreakawayHasSeparated?: boolean;
  gcRank?: number;
  komRank?: number;
  sprintRank?: number;
  activeJersey?: StageRaceJerseyType;
  activeJerseyDelegated?: boolean;
  contestingBannerId?: string;
  contestingBannerDistanceMeters?: number;
  contestingBannerType?: 'sprint' | 'kom';
  postBannerDriftRemainingSec?: number;
  isProtectedSprinter?: boolean;
  leadOutOrder?: number;
  includeInSprintTrain?: boolean;
}

export interface StageRaceMidStageSnapshot {
  stageNumber: number;
  elapsedSeconds: number;
  winnerFinishTime: number | null;
  lastKomAnnounced: boolean;
  lastFinishAnnounced: boolean;
  allFinishedAnnounced: boolean;
  activeSectorId: string;
  tacticalStatusText: string;
  final600Slowed?: boolean;
  feedStationsMeters: number[];
  announcedFeedStations: number[];
  playerTeamOrder: TeamOrder;
  teamOrderSchemaVersion?: number;
  yellCooldownSec?: number;
  finishers: RaceFinisher[];
  bannerCrossings: BannerCrossingRecord[];
  commentary: RaceCommentary[];
  riders: MidStageRiderSnapshot[];
  usedTrainerInStage?: boolean;
}

export type StageRaceSlotIndex = 0 | 1 | 2;

export interface StageRaceSaveData {
  version: 1;
  slotIndex?: StageRaceSlotIndex;
  division?: TourDivision;
  tourRunId?: string;
  trainerStagesCompleted?: number;
  tour: StageRaceDefinition;
  currentStageIndex: number; // 0-based index of active or next stage
  phase: 'between-stages' | 'mid-stage' | 'completed';
  difficulty: DifficultyLevel;
  playerRiderId: string;
  focusedRiderId?: string;
  teamSelection?: StageRaceTeamSelection;
  pendingStageJobs?: Record<string, StageJob>;
  lockedRoster: TourLockedRiderDef[];
  riderStats: Record<string, RiderTourStats>;
  completedStages: TourStageResult[];
  midStageSnapshot?: StageRaceMidStageSnapshot;
  seasonSlotIndex?: SeasonSlotIndex;
  seasonEventIndex?: number;
  seasonCompetitionMultiplier?: SeasonCompetitionMultiplier;
  seasonTop10AvgRating?: number;
  updatedAt: number;
}

export type StageRaceSaveSlots = [
  StageRaceSaveData | null,
  StageRaceSaveData | null,
  StageRaceSaveData | null,
];

export type TrainerRaceEventKind = 'single-race' | 'tour-stage' | 'tour-overall';

export type TrainerRaceMakeup =
  | 'grand-tour'
  | 'rivals'
  | 'random'
  | 'team'
  | 'world-championships'
  | 'national-championships'
  | 'stage-race';

export interface TrainerRaceFinisherSnapshot {
  rank: number;
  riderId: string;
  name: string;
  lastName: string;
  team: string;
  nationality: string;
  jerseyColor: string;
  deltaText: string;
  finishTimeSec: number;
  isPlayer: boolean;
}

export interface TrainerRaceTelemetrySummary {
  avgPowerWatts: number;
  normalizedPowerWatts: number;
  maxPowerWatts: number;
  avgCadenceRpm: number;
  maxCadenceRpm: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  totalWorkKj: number;
  aboveCpKj: number;
  intensityFactor?: number;
  trainingStressScore?: number;
  avgSpeedKph: number;
  totalAscentMeters: number;
  trainerName?: string;
  userCpWattsAtRace: number;
  sampleCount: number;
}

export interface TrainerRaceTourSummary {
  gcRank: number;
  komRank: number;
  sprintRank: number;
  teamRank?: number;
  gcTimeSec: number;
  gcGapText: string;
  komPoints: number;
  sprintPoints: number;
  jerseysWon: Array<'gc' | 'kom' | 'sprint'>;
  stageWinCount: number;
  stagesCompleted: number;
  trainerStagesCompleted: number;
}

export interface TrainerRaceRecord {
  version: 1;
  id: string;
  completedAt: number;
  eventKind: TrainerRaceEventKind;
  division: TourDivision;
  raceMakeup: TrainerRaceMakeup;
  difficulty: DifficultyLevel;
  courseKey: string;
  courseName: string;
  distanceKm: number;
  ascentMeters: number;
  tourRunId?: string;
  tourName?: string;
  stageNumber?: number;
  totalStages?: number;
  riderId: string;
  riderName: string;
  riderTeam: string;
  riderNationality: string;
  riderJerseyColor: string;
  fieldSize: number;
  playerRank: number;
  playerFinishTimeSec: number;
  playerDeltaText: string;
  winnerName: string;
  winnerTeam: string;
  topFinishers: TrainerRaceFinisherSnapshot[];
  tourSummary?: TrainerRaceTourSummary;
  telemetry: TrainerRaceTelemetrySummary;
  notes?: string;
}

export interface CoursePrDelta {
  isFirstAttempt: boolean;
  isNewTimePr: boolean;
  isNewRankPr: boolean;
  isNewPowerPr: boolean;
  prevBestTimeSec?: number;
  prevBestRank?: number;
  prevBestNpWatts?: number;
}

export interface TrainerHistoryReceipt {
  recordId: string;
  eventKind: TrainerRaceEventKind;
  courseName: string;
  tourOverallRecordId?: string;
  prDelta: CoursePrDelta;
}

export interface PacingWaypoint {
  distanceKm: number;
  targetWatts: number;
  tacticalIntent: TacticalRole;
  note: string;
}

export interface GroupPacelineState {
  queue: string[];           // Ordered list of rider IDs in rotation
  activePullerId: string;    // Currently pulling rider
  phase: 'pulling' | 'rotating-off';
  phaseTimer: number;        // Elapsed seconds in current phase
  pullDuration: number;      // 4s (<=4 riders), 6s (5-8 riders), 8s (9+ riders)
  dropDuration: number;      // 2.0s in Z1
  mode?: PacelineRotationMode;
  workingQueue?: string[];
  sitInQueue?: string[];
  droppingIds?: string[];
  workingLaneM?: number;
  dropBackLaneM?: number;
  dropSide?: -1 | 1;
  groupTargetSpeedMps?: number;
  prevLeaderId?: string | null;
  pullThroughHesitationSec?: number;
  rejoiningActive?: boolean;
  urgency?: number;
}

export type PelotonChaseState = 'CONTROLLED' | 'URGENT' | 'FULL_GAS';

export type ChaseCoalitionPhase = 'INACTIVE' | 'LEASH' | 'STRUCTURED_REEL_IN' | 'PANIC';

export type ChaseRiderStatus =
  | 'IDLE'
  | 'FILTERING'
  | 'PACELINE_PULLING'
  | 'PACELINE_DRAFTING'
  | 'PEELING_OFF'
  | 'SPENT';

export interface ChaseCoalitionPacingSnapshot {
  distanceToFinishM: number;
  gapMeters: number;
  gapSeconds: number;
  breakawaySpeedMps: number;
  pelotonSpeedMps: number;
  catchDistanceM: number;
  timeToCatchSec: number;
  requiredClosingSpeedMps: number;
  targetChaseSpeedMps: number;
  catchRateSecPerKm: number;
}

export interface ChaseCoalitionState {
  active: boolean;
  phase: ChaseCoalitionPhase;
  eligibleTeams: string[]; // 2-4 interested teams without a rider in the breakaway
  pacelineRiderIds: string[]; // Ordered front-to-back active chase paceline (index 0 = front puller)
  filteringRiderIds: string[]; // Chasers filtering up outside road edge from deep in the peloton
  peelingRiderIds: string[]; // Chasers currently peeling off laterally at end of pull
  panicSpentRiderIds: string[]; // Chasers who burned W' to 10-15% in Panic and dropped back into pack
  laneNormX: number; // Lateral lane anchor of the chase paceline
  pacing: ChaseCoalitionPacingSnapshot;
  timeSinceLastPacingSec: number; // Accumulator for 1Hz dynamic closing-speed pacing updates
  smoothedBreakawaySpeedMps?: number;
  lastBreakawayGroupId?: string;
}

export interface PelotonGroup {
  id: string;
  name: string;
  riderIds: string[];
  leaderId: string;
  avgSpeed: number;
  leadDistance: number;
  gapToNextAheadMeters: number;
  gapToNextAheadSeconds: number;
  gapToLeaderSeconds?: number;            // Front-to-front time gap from race leader (Virtual Timing Mats)
  displayedGapToLeaderSeconds?: number;   // Cadence-smoothed HUD front-to-front gap behind race leader
  displayedGapToNextAheadSeconds?: number;// Cadence-smoothed HUD interval behind group immediately ahead
  gapDelta5s?: number;                    // 5-second rolling delta of front-to-front gap (<0 closing, >0 opening)
  gapTrend?: 'closing' | 'opening' | 'steady';
  pacelineState?: GroupPacelineState;
  harmony?: number;          // 0 - 100 group cooperation harmony
  pullerRatio?: number;      // 0.0 - 1.0 fraction of riders taking pulls
  drainProtectionTimer?: number; // Remaining seconds of drain immunity (e.g. 10s after attack)
  chatterCooldown?: number;      // Group-wide silence timer (seconds) after a rider speaks
  chaseState?: PelotonChaseState; // Evaluated peloton chase urgency tier ('CONTROLLED' | 'URGENT' | 'FULL_GAS')
  lastChaseEvalTimeSec?: number;  // Race clock timestamp when chaseState was last evaluated
  chaseCoalition?: ChaseCoalitionState; // Shared multi-team ChaseCoalition state machine & paceline
  chaingangState?: GroupChaingangState; // Live Chaingang double-paceline conveyor state
  raceFormation?: RaceFormationState;
  raceFormationDirectives?: Record<string, RaceFormationRiderDirective>;
  raceFormationHud?: RaceFormationHudSummary;
  raceFormationCruiseSpeedMps?: number;
}

export interface RaceCommentary {
  id: string;
  timestampSec: number;
  distanceKm: number;
  message: string;
  importance: 'normal' | 'breakaway' | 'climb' | 'attack' | 'finish' | 'warning';
}

export interface NeutralPaceCarState {
  active: boolean;
  distance: number; // meters along track
  speed: number; // m/s
  powerWatts: number; // eased warmup launch ramping smoothly from 200W toward 300W at neutralEndMeters
  massKg: number; // 65 kg
  cdaBase: number; // 0.30 m^2
  neutralEndMeters: number; // min(2500, totalDistanceKm * 1000 * 0.05)
  laneM: number; // physical lateral lane in meters (-2.52m roadside during post-KM 0 exit)
  exitElapsedSec: number; // seconds elapsed since crossing KM 0
  visible: boolean; // visible during neutralized rollout and brief pull-off exit
}

export type IntervalsCurveWindow = '42d' | '84d' | 's0' | '1y' | 'all';

export interface IntervalsEstimateSnapshot {
  window: IntervalsCurveWindow;
  eFtpWatts: number | null;
  wPrimeJoules: number | null;
  pMaxWatts: number | null;
  modelType?: string;
  syncedAt: number;
  athleteName?: string;
}

export interface UserPowerProfile {
  enabled: boolean;
  userCpWatts: number;
  userMaxSprintWatts: number;
  userWPrimeJoules?: number; // Optional user anaerobic W' in Joules; auto-estimated from CP when omitted
  trainerDifficultyPercent: number; // 0 - 100% road gradient feel sent to FTMS trainer
  powerSmoothingSeconds: 1 | 3;
  maxChainringTeeth?: number; // Real-world largest chainring (36-60T, default 50)
  minCogTeeth?: number; // Real-world smallest cassette cog (9-14T, default 11)
  heightCm?: number; // Player height in cm (145-210 cm, default 178)
  weightKg?: number; // Player weight in kg (35-140 kg, default 70)
  intervalsEstimate?: IntervalsEstimateSnapshot; // Optional provenance from last Intervals.icu performance estimate sync
}

export interface FtmsSimTelemetry {
  gradePercent: number;
  rawGradePercent: number;
  crr: number;
  cwKgPerM: number;
  effectiveCwKgPerM?: number;
  gearScaleFactor?: number;
  proGearingLabel?: string;
  userGearingLabel?: string;
  windSpeedMps: number;
  draftPercent: number;
  surface: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';
}

export interface BikeGearState {
  frontGear: number | null; // 1-based chainring index (OpenBikeControl 0x04)
  rearGear: number | null; // 1-based cassette cog index (OpenBikeControl 0x05)
  flatGear: number | null; // 1-based flat virtual gear index (OpenBikeControl 0x03)
  mode: 'chainring-cassette' | 'flat';
  updatedAtMs: number;
}

export type BikeControlAction =
  | {
      type: 'steer';
      direction: 'left' | 'right';
    }
  | {
      type: 'shift';
      direction: 'up' | 'down';
    };

export interface BluetoothTelemetryState {
  supported: boolean;
  trainerStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
  trainerName: string | null;
  trainerError: string | null;
  supportsSimControl: boolean;
  hrStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
  hrName: string | null;
  hrError: string | null;
  controllerStatus?: 'disconnected' | 'connecting' | 'connected' | 'error';
  controllerName?: string | null;
  controllerError?: string | null;
  controllerSource?: 'trainer' | 'standalone' | null;
  bikeGear?: BikeGearState | null;
  lastControllerPacketMs?: number;
  rawPowerWatts: number;
  cadenceRpm: number | null;
  trainerSpeedKph: number | null;
  heartRateBpm: number | null;
  lastPowerPacketMs: number;
  lastHrPacketMs: number;
  simTelemetry?: FtmsSimTelemetry;
  trainerControlMode?: 'sim' | 'erg';
  ergTargetWatts?: number | null;
}

// ==========================================
// Full Season Mode Campaign (9-Event WorldTour Calendar)
// ==========================================

export type SeasonSlotIndex = 0 | 1 | 2;

export type SeasonEventSlotType = 'stage-race' | 'classic' | 'monument' | 'grand-tour';

export type SeasonEventTier = 'tier-1' | 'tier-2';

export type SeasonAiLeaderTag = 'tdf-leader' | 'classics-leader' | 'support';

export interface SeasonAiRiderRoleProfile {
  riderId: string;
  teamName: string;
  isTdfLeader: boolean;
  isClassicsLeader: boolean;
  tags: SeasonAiLeaderTag[];
  primaryRole: SeasonAiLeaderTag;
  tdfScore: number;
  classicsScore: number;
}

export interface SeasonSelectionContext {
  eventIndex: number;
  calendar: SeasonCalendarEvent[];
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState>;
  aiRoleProfilesByRiderId?: Record<string, SeasonAiRiderRoleProfile>;
  ridersPerTeam?: number;
}

export type SeasonCompetitionMultiplier = 1 | 1.5 | 2 | 4;

export interface SeasonCalendarEvent {
  eventIndex: number; // 0..8
  slotType: SeasonEventSlotType;
  tier?: SeasonEventTier;
  uciCategory?: UciRaceCategory;
  blockIndex?: number;
  slotLabel: string; // e.g. "EVENT 1 · STAGE RACE 1", "EVENT 4 · MONUMENT 1", "EVENT 9 · GRAND TOUR FINALE"
  title: string;
  opponentMode: StageRaceOpponentMode; // Retained for backward compatibility; Season Mode uses independent AI Lookahead Scheduler
  route?: CourseRoute; // Populated for 'classic' and 'monument'
  tour?: StageRaceDefinition; // Populated for 'stage-race' and 'grand-tour'
  totalDays?: number;
  status: 'upcoming' | 'in-progress' | 'completed';
  competitionMultiplier?: SeasonCompetitionMultiplier;
  top10AvgRating?: number;
  winnerId?: string;
  winnerName?: string;
  winnerTeam?: string;
  userBestRank?: number;
  userBestRiderName?: string;
  userPointsEarned?: number;
  completedAt?: number;
}

export interface SeasonRiderFatigueState {
  riderId: string;
  fatigue: number; // Continuous 0..100 physiological fatigue score (default 0)
  startingGlycogenPct: number; // Starting glycogen fraction 0.80..1.00 (default 1.00)
  fatigued: boolean; // True when fatigue > 0 (retained for compatibility)
  lastGlycogenPercent: number; // 0..100 ending glycogen % from last stage/race
  lastTotalWPrimeBurned?: number; // Cumulative W' burned (Joules) in last stage/race
  lastStageLoad?: number; // Calculated stageLoad added at end of last stage/race
  updatedAtEventIndex: number;
  updatedAtStageNumber?: number;
}

export interface SeasonTeamStanding {
  teamName: string;
  jerseyColor: string;
  accentColor: string;
  points: number;
  stageWins: number;
  classicWins: number;
  monumentWins: number;
  gcWins: number;
  sprintJerseys: number;
  komJerseys: number;
  podiums: number;
  isUserTeam: boolean;
}

export interface SeasonRiderStanding {
  riderId: string;
  riderName: string;
  teamName: string;
  nationality: string;
  jerseyColor: string;
  rating: number;
  phenotype: string;
  points: number;
  stageWins: number;
  classicWins: number;
  monumentWins: number;
  gcWins: number;
  sprintJerseys: number;
  komJerseys: number;
  podiums: number;
  eventsEntered: number;
  isUserTeam: boolean;
}

export type SeasonPointAwardCategory =
  | 'classic'
  | 'monument'
  | 'stage'
  | 'gc'
  | 'sprint'
  | 'kom';

export interface SeasonPointAwardEntry {
  riderId: string;
  riderName: string;
  teamName: string;
  nationality: string;
  jerseyColor: string;
  rank: number;
  category: SeasonPointAwardCategory;
  basePoints: number;
  multiplier: SeasonCompetitionMultiplier;
  awardedPoints: number;
  isUserTeam: boolean;
  isPlayer: boolean;
}

export interface SeasonEventResultLog {
  id: string;
  eventIndex: number;
  slotType: SeasonEventSlotType;
  eventName: string;
  stageNumber?: number;
  totalStages?: number;
  isFinalTourClassification?: boolean;
  competitionMultiplier: SeasonCompetitionMultiplier;
  top10AvgRating: number;
  winnerId: string;
  winnerName: string;
  winnerTeam: string;
  awards: SeasonPointAwardEntry[];
  newlyFatiguedRiderIds: string[];
  clearedFatigueRiderIds: string[];
  completedAt: number;
}

export interface SeasonSaveData {
  version: 1;
  slotIndex: SeasonSlotIndex;
  seasonName: string;
  division: TourDivision;
  userTeamName: string;
  difficulty: DifficultyLevel;
  campaignLevel?: SeasonCampaignLevel;
  currentEventIndex: number; // 0..8
  status: 'in-progress' | 'completed';
  ridersPerTeam?: number;
  calendar: SeasonCalendarEvent[];
  activeStageRaceSave: StageRaceSaveData | null;
  activeClassicMidRideId?: string | null;
  lastSquadSelection?: StageRaceTeamSelection;
  teamStandings: Record<string, SeasonTeamStanding>;
  riderStandings: Record<string, SeasonRiderStanding>;
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState>;
  aiRoleProfilesByRiderId?: Record<string, SeasonAiRiderRoleProfile>;
  eventResultsLog: SeasonEventResultLog[];
  updatedAt: number;
}

export type SeasonSaveSlots = [
  SeasonSaveData | null,
  SeasonSaveData | null,
  SeasonSaveData | null,
];






