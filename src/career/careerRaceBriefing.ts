/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { classifyCourseArchetype } from '../game/courseArchetype.ts';
import type {
  CompetitionTarget,
  CourseArchetype,
  CourseRoute,
  StageJob,
  StageRaceTeamRole,
} from '../game/types.ts';
import { isLeaderTeamRole } from '../game/roster.ts';
import { getRiderLastName } from '../game/riderNames.ts';
import { getStageJobShortTag } from '../game/stageTactics.ts';
import type {
  DomestiqueReleasePlan,
  RealisticLeaderGoal,
} from './careerDsObjectives.ts';

export interface CareerBriefingSquadMember {
  id: string;
  proId?: string;
  name: string;
  teamRole: StageRaceTeamRole;
  teamTarget?: CompetitionTarget;
  job: StageJob;
}

export interface CareerDsRacePlanInput {
  route: CourseRoute;
  eventName?: string;
  eventKind?: 'season' | 'classic' | 'monument' | 'nationals' | 'worlds';
  isStageRace: boolean;
  stageNumber?: number;
  totalStages?: number;
  playerId: string;
  playerRole: StageRaceTeamRole;
  playerJob: StageJob;
  squad: CareerBriefingSquadMember[];
  protectedSprinterId?: string;
  leaderGoal?: RealisticLeaderGoal | null;
  leaderGoalRiderName?: string;
  domestiqueReleasePlan?: DomestiqueReleasePlan | null;
  expectedRank?: number;
  fieldSize?: number;
}

export interface CareerDsRacePlan {
  roleLabel: string;
  jobShortLabel: string;
  archetype: CourseArchetype;
  archetypeLabel: string;
  distanceKm: number;
  ascentMeters: number;
  paragraph: string;
  ordersNote: string;
  isReadOnlyOrders: boolean;
  isSoloEntry: boolean;
  leaderGoalSummary?: string;
  leaderGoalTargetRank?: number;
  releaseCheckpointSummary?: string;
  releaseDistanceKm?: number;
  expectedRank?: number;
  fieldSize?: number;
}

const ARCHETYPE_LABELS: Record<CourseArchetype, string> = {
  'pure-sprint': 'Flat Sprint',
  'reduced-sprint': 'Rolling Sprint',
  cobbles: 'Cobbled Classic',
  'punchy-classic': 'Punchy Classic',
  'medium-mountain': 'Medium Mountain',
  'high-mountain-gc': 'High Mountain',
};

const JOB_PLAIN_LABELS: Record<StageJob, string> = {
  'win-stage': 'Ride for Victory',
  'protect-gc': 'Defend GC',
  'gain-gc': 'Gain GC Time',
  'earn-sprint-points': 'Target Sprint Points',
  'protect-sprint': 'Defend Points Lead',
  'earn-kom-points': 'Target KOM Points',
  'protect-kom': 'Defend KOM Lead',
  'protect-leader': 'Protect L1',
  'protect-secondary': 'Protect L2',
  'protect-third': 'Protect L3',
  'lead-out': 'Lead-Out',
  breakaway: 'Breakaway',
  'mark-gc': 'Mark GC Rivals',
  'mark-kom': 'Mark KOM Rivals',
  'go-for-win': 'Opportunistic Win',
};

function getLastName(fullName: string): string {
  return getRiderLastName(fullName) || fullName;
}

function normalizeId(value?: string): string {
  return (value || '').trim().toLowerCase();
}

function memberMatchesId(member: CareerBriefingSquadMember, id?: string): boolean {
  if (!id) return false;
  const target = normalizeId(id);
  return normalizeId(member.id) === target || normalizeId(member.proId) === target;
}

function formatNameList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

function getTerrainSentence(input: {
  archetype: CourseArchetype;
  distanceKm: number;
  ascentMeters: number;
  isStageRace: boolean;
  isSummitFinish: boolean;
  eventKind?: CareerDsRacePlanInput['eventKind'];
  lateKicker: boolean;
  stageNumber?: number;
  totalStages?: number;
}): string {
  const distText = `${Math.round(input.distanceKm * 10) / 10} km`;
  const elevText = `${Math.round(input.ascentMeters)} m`;
  const stagePrefix =
    input.isStageRace && input.stageNumber && input.totalStages
      ? `Stage ${input.stageNumber} of ${input.totalStages} is a `
      : input.eventKind === 'worlds'
        ? 'World Championships road race is a '
        : input.eventKind === 'nationals'
          ? 'National Championships road race is a '
          : 'Today is a ';

  switch (input.archetype) {
    case 'pure-sprint':
      return `${stagePrefix}${distText} flat sprint day (${elevText} climbing) built for a controlled bunch finish.`;
    case 'reduced-sprint':
      return `${stagePrefix}${distText} rolling course (${elevText} climbing) that should come down to a reduced sprint${input.lateKicker ? ' after a late kicker' : ''}.`;
    case 'cobbles':
      return `${stagePrefix}${distText} cobbled test (${elevText} climbing) where positioning before the sectors will decide the race.`;
    case 'punchy-classic':
      return `${stagePrefix}${distText} punchy profile (${elevText} climbing) that favors repeated hard efforts on the steep hills.`;
    case 'medium-mountain':
      return `${stagePrefix}${distText} medium-mountain day (${elevText} climbing)${input.isSummitFinish ? ' finishing uphill' : ''} where the climbs will thin out the front group.`;
    case 'high-mountain-gc':
      return `${stagePrefix}${distText} high-mountain test (${elevText} climbing)${input.isSummitFinish ? ' ending on a summit finish' : ''} built for the strongest climbers.`;
  }
}

function describeTargetObjective(
  target: CompetitionTarget | undefined,
  archetype: CourseArchetype,
  isStageRace: boolean
): string {
  if (!isStageRace) {
    if (archetype === 'pure-sprint' || archetype === 'reduced-sprint') return 'the finish sprint';
    if (archetype === 'high-mountain-gc' || archetype === 'medium-mountain') return 'the decisive climbs';
    return 'the win';
  }
  if (target === 'gc') return 'GC time and the overall';
  if (target === 'sprint') return 'sprint points';
  if (target === 'kom') return 'KOM points';
  return 'the stage result';
}

function getLeaderSquadSupportSummary(
  teammates: CareerBriefingSquadMember[],
  playerId: string,
  allMembers: CareerBriefingSquadMember[]
): string {
  if (teammates.length === 0) return '';

  const protectingPlayer = teammates.filter(
    (m) =>
      m.job === 'protect-leader' && memberMatchesId(allMembers[0], playerId) ||
      (m.job === 'protect-secondary' &&
        memberMatchesId(
          allMembers.find((r) => r.teamRole === 'secondary-leader') || allMembers[0],
          playerId
        )) ||
      (m.job === 'protect-third' &&
        memberMatchesId(
          allMembers.find((r) => r.teamRole === 'third-leader') || allMembers[0],
          playerId
        ))
  );
  const leadOutCount = teammates.filter((m) => m.job === 'lead-out').length;
  const breakawayCount = teammates.filter((m) => m.job === 'breakaway').length;
  const markingCount = teammates.filter(
    (m) => m.job === 'mark-gc' || m.job === 'mark-kom'
  ).length;
  const parts: string[] = [];

  if (protectingPlayer.length > 0) {
    parts.push(
      `${protectingPlayer.length} ${protectingPlayer.length === 1 ? 'teammate shelters' : 'teammates shelter'} you`
    );
  }
  if (leadOutCount > 0) {
    parts.push(`${leadOutCount} ${leadOutCount === 1 ? 'rider handles' : 'riders handle'} the lead-out`);
  }
  if (markingCount > 0) {
    parts.push(`${markingCount} ${markingCount === 1 ? 'marks' : 'mark'} rival moves`);
  }
  if (breakawayCount > 0) {
    parts.push(`${breakawayCount} ${breakawayCount === 1 ? 'covers' : 'cover'} the breakaway`);
  }

  if (parts.length === 0) return '';
  return ` Your squad plan has ${formatNameList(parts)}.`;
}

function getDomestiqueOrderSentence(input: {
  playerJob: StageJob;
  leaderL1?: CareerBriefingSquadMember;
  leaderL2?: CareerBriefingSquadMember;
  leaderL3?: CareerBriefingSquadMember;
  protectedSprinter?: CareerBriefingSquadMember;
  otherLeaders: CareerBriefingSquadMember[];
  isStageRace: boolean;
  archetype: CourseArchetype;
}): string {
  const { playerJob, leaderL1, leaderL2, leaderL3, protectedSprinter, otherLeaders, isStageRace } =
    input;
  const l1Name = leaderL1 ? getLastName(leaderL1.name) : 'our leader';
  const l2Name = leaderL2 ? getLastName(leaderL2.name) : l1Name;
  const l3Name = leaderL3 ? getLastName(leaderL3.name) : l1Name;
  const sprinterName = protectedSprinter ? getLastName(protectedSprinter.name) : l1Name;
  const teamGoalTarget = leaderL1?.teamTarget;
  const goalText = describeTargetObjective(teamGoalTarget, input.archetype, isStageRace);

  switch (playerJob) {
    case 'protect-leader':
      return `We are riding for ${l1Name} to target ${goalText}, so stay close, shield the wind, and keep ${l1Name} near the front.`;
    case 'protect-secondary':
      return `Your job is to protect ${l2Name} alongside our team plan, keeping them sheltered and ready for the key phase.`;
    case 'protect-third':
      return `Your job is to look after ${l3Name}, staying in the same group and pacing whenever the race splits.`;
    case 'lead-out':
      return `Stay tucked in until the final 5 km, then form the sprint train and deliver ${sprinterName} cleanly to the line.`;
    case 'breakaway':
      return `Look for an early move after the rollout to put pressure on rivals and take the load off ${otherLeaders.length > 0 ? formatNameList(otherLeaders.map((r) => getLastName(r.name))) : l1Name}.`;
    case 'mark-gc':
      return `Shadow dangerous GC moves without pulling on the front, keeping ${l1Name}'s rivals in check all day.`;
    case 'mark-kom':
      return `Follow climbers chasing mountain points without doing free work so we protect our team's position on the climbs.`;
    case 'go-for-win':
      return `Save your legs early—you have a free card to follow late selections and sprint if the opening comes.`;
    default:
      return `Support ${l1Name} today, stay near the front in the key moments, and save energy for your DS calls.`;
  }
}

function getLeaderOrderSentence(input: {
  playerJob: StageJob;
  playerMember?: CareerBriefingSquadMember;
  otherLeaders: CareerBriefingSquadMember[];
  teammates: CareerBriefingSquadMember[];
  squad: CareerBriefingSquadMember[];
  playerId: string;
  isStageRace: boolean;
  archetype: CourseArchetype;
  isSoloEntry: boolean;
  eventKind?: CareerDsRacePlanInput['eventKind'];
}): string {
  const { playerJob, isSoloEntry, eventKind, teammates, squad, playerId } = input;
  const supportTail = isSoloEntry
    ? ''
    : getLeaderSquadSupportSummary(teammates, playerId, squad);

  if (isSoloEntry && eventKind === 'nationals') {
    return 'You line up solo against compatriots in your trade kit, so race smart, follow dangerous moves, and time your finish.';
  }

  const coLeaderNote =
    input.otherLeaders.length > 0
      ? ` Co-leader${input.otherLeaders.length > 1 ? 's' : ''} ${formatNameList(input.otherLeaders.map((r) => getLastName(r.name)))} share team options.`
      : '';

  switch (playerJob) {
    case 'protect-gc':
      return `You are leading the GC defense—follow direct rivals closely, stay sheltered on flat sectors, and avoid wasting matches.${coLeaderNote}${supportTail}`;
    case 'gain-gc':
      return `Save your legs for the steepest climb of the day, then strike hard to put time into your rivals.${coLeaderNote}${supportTail}`;
    case 'earn-sprint-points':
      return `Stay protected in the front group and contest the intermediate and finish sprints for points.${coLeaderNote}${supportTail}`;
    case 'protect-sprint':
      return `Mark your closest points rivals, stay high in the bunch, and defend your sprint lead through the line.${coLeaderNote}${supportTail}`;
    case 'earn-kom-points':
      return `Conserve between climbs and punch over the categorized crests to build your mountain tally.${coLeaderNote}${supportTail}`;
    case 'protect-kom':
      return `Track the main climbers on every rated ascent to keep control of the mountain classification.${coLeaderNote}${supportTail}`;
    case 'breakaway':
      return `Be active in the early moves to hunt points up the road while rivals chase behind.${coLeaderNote}${supportTail}`;
    case 'win-stage':
    default:
      return `You are the team leader today—conserve energy early, stay out of trouble in the key section, and play for the win.${coLeaderNote}${supportTail}`;
  }
}

export function buildCareerDsRacePlan(input: CareerDsRacePlanInput): CareerDsRacePlan {
  const classification = classifyCourseArchetype(input.route);
  const { archetype, isSummitFinish, lateKicker } = classification;
  const distanceKm = input.route.totalDistanceKm || 0;
  const ascentMeters = input.route.totalAscentMeters ?? classification.totalAscentM ?? 0;
  const isSoloEntry = input.eventKind === 'nationals' || input.squad.length <= 1;
  const isDomestique = input.playerRole === 'domestique' && !isSoloEntry;
  const isReadOnlyOrders = input.playerRole === 'domestique' && !isSoloEntry;

  const leaderL1 = input.squad.find((m) => m.teamRole === 'leader') ?? input.squad[0];
  const leaderL2 = input.squad.find((m) => m.teamRole === 'secondary-leader');
  const leaderL3 = input.squad.find((m) => m.teamRole === 'third-leader');
  const playerMember = input.squad.find((m) => memberMatchesId(m, input.playerId));
  const teammates = input.squad.filter((m) => !memberMatchesId(m, input.playerId));
  const otherLeaders = teammates.filter((m) => isLeaderTeamRole(m.teamRole));
  const protectedSprinter =
    input.squad.find((m) => memberMatchesId(m, input.protectedSprinterId)) ?? leaderL1;

  const terrainSentence = getTerrainSentence({
    archetype,
    distanceKm,
    ascentMeters,
    isStageRace: input.isStageRace,
    isSummitFinish,
    eventKind: input.eventKind,
    lateKicker,
    stageNumber: input.stageNumber,
    totalStages: input.totalStages,
  });

  const orderSentence = isDomestique
    ? getDomestiqueOrderSentence({
        playerJob: input.playerJob,
        leaderL1,
        leaderL2,
        leaderL3,
        protectedSprinter,
        otherLeaders,
        isStageRace: input.isStageRace,
        archetype,
      })
    : getLeaderOrderSentence({
        playerJob: input.playerJob,
        playerMember,
        otherLeaders,
        teammates,
        squad: input.squad,
        playerId: input.playerId,
        isStageRace: input.isStageRace,
        archetype,
        isSoloEntry,
        eventKind: input.eventKind,
      });

  const roleLabel = isSoloEntry
    ? 'Solo Entry'
    : isDomestique
      ? 'Domestique'
      : input.playerRole === 'secondary-leader'
        ? 'Co-Leader'
        : input.playerRole === 'third-leader'
          ? 'Leader 3'
          : 'Team Leader';

  const jobShortLabel =
    JOB_PLAIN_LABELS[input.playerJob] || getStageJobShortTag(input.playerJob) || 'Ride Plan';

  const ordersNote = isSoloEntry
    ? input.eventKind === 'nationals'
      ? 'Everyone races independently in trade team kit for the national title.'
      : 'You are lining up solo today — race your own plan and pick your moment.'
    : isReadOnlyOrders
      ? 'Orders are set by your DS — watch live radio calls during the race.'
      : 'Squad is locked to your Career roster; adjust teammate jobs below.';

  const goalRiderName = input.leaderGoalRiderName || leaderL1?.name;
  const leaderGoalSummary =
    input.leaderGoal && goalRiderName
      ? `${getLastName(goalRiderName)}: ${input.leaderGoal.rationaleLabel}`
      : input.leaderGoal
        ? input.leaderGoal.rationaleLabel
        : undefined;

  const formatReleaseLabel = (plan: DomestiqueReleasePlan): string => {
    const label = plan.landmarkLabel.trim();
    if (/km\s+to\s+go/i.test(label)) return label;
    return `${label} (${plan.distanceRemainingAtReleaseKm.toFixed(1)} km to go)`;
  };

  const formattedReleaseLabel =
    isDomestique && input.domestiqueReleasePlan
      ? formatReleaseLabel(input.domestiqueReleasePlan)
      : undefined;

  const releaseCheckpointSummary = formattedReleaseLabel;

  const goalClause =
    input.leaderGoal && goalRiderName
      ? ` Realistic stage target for ${getLastName(goalRiderName)}: ${input.leaderGoal.rationaleLabel}.`
      : '';
  const releaseClause = formattedReleaseLabel
    ? ` Your score locks at ${formattedReleaseLabel}; stay with the leader past that point for Overtime Bonus Flex XP & DS Trust.`
    : '';

  return {
    roleLabel,
    jobShortLabel,
    archetype,
    archetypeLabel: ARCHETYPE_LABELS[archetype],
    distanceKm,
    ascentMeters,
    paragraph: `${terrainSentence} ${orderSentence}${goalClause}${releaseClause}`.trim(),
    ordersNote,
    isReadOnlyOrders,
    isSoloEntry,
    leaderGoalSummary,
    leaderGoalTargetRank: input.leaderGoal?.targetRank,
    releaseCheckpointSummary,
    releaseDistanceKm:
      isDomestique && input.domestiqueReleasePlan
        ? input.domestiqueReleasePlan.releaseDistanceKm
        : undefined,
    expectedRank:
      typeof input.expectedRank === 'number' && Number.isFinite(input.expectedRank)
        ? Math.max(1, Math.round(input.expectedRank))
        : undefined,
    fieldSize:
      typeof input.fieldSize === 'number' && Number.isFinite(input.fieldSize)
        ? Math.max(1, Math.round(input.fieldSize))
        : undefined,
  };
}
