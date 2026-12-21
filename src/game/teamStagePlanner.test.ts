/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCourseArchetype } from './courseArchetype.ts';
import { resolveTeamStagePlan, type PlannerRiderInput } from './teamStagePlanner.ts';
import { assignDefaultJobsToSquad, getAvailableDomestiqueStageJobs, getAvailableLeaderStageJobs } from './stageTactics.ts';
import { getLeadOutTargetLeader } from './ai.ts';
import { applyPreRaceSprintTrainSelectionToSquad } from './sprintTrain.ts';
import { getRosterForDivision, isLeaderTeamRole } from './roster.ts';
import { SHIPPED_COURSE_ROUTES } from './shippedCourses.ts';
import type { CourseRoute, RiderState } from './types.ts';

function findRoute(substring: string): CourseRoute {
  const found = SHIPPED_COURSE_ROUTES.find((r) => r.name.includes(substring));
  assert.ok(found, `Expected shipped route matching "${substring}"`);
  return found;
}

function getVismaSquad(): PlannerRiderInput[] {
  const roster = getRosterForDivision('mens');
  const names = ['Vingegaard', 'van Aert', 'Brennan', 'Jorgenson', 'Hagenes'];
  return names.map((n) => {
    const rider = roster.find((r) => r.name.includes(n));
    assert.ok(rider, `Expected Visma rider matching "${n}"`);
    return rider;
  });
}

function makeRiderState(overrides: Partial<RiderState> & Pick<RiderState, 'id' | 'name'>): RiderState {
  return {
    bib: 1,
    team: 'Test Team',
    isPlayer: false,
    isUserTeam: true,
    teamRole: 'domestique',
    archetype: 'allrounder',
    phenotype: 'All-Rounder',
    criticalPower: 380,
    weightKg: 70,
    heightCm: 180,
    cdaBase: 0.285,
    wPrimeJoules: 22000,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    maxSprintPower: 1180,
    rating: 80,
    distance: 40000,
    speed: 12,
    power: 300,
    targetPower: 300,
    gradient: 0,
    currentGradient: 0,
    lane: 0,
    targetLane: 0,
    lateralVelocity: 0,
    fatigue: 0,
    stamina: 100,
    glycogen: 100,
    gelsRemaining: 3,
    gelCooldown: 0,
    harmony: 80,
    hasFinished: false,
    isBonked: false,
    isDrafting: false,
    draftSavings: 0,
    jerseyColor: '#ffcc00',
    accentColor: '#000000',
    shortsColor: '#000000',
    helmetColor: '#000000',
    nationality: 'BEL',
    ...overrides,
  } as RiderState;
}

describe('classifyCourseArchetype on shipped routes', () => {
  it('classifies key 1-day Classics and Stage Race stages accurately', () => {
    const philly = classifyCourseArchetype(findRoute('Philly'));
    assert.equal(philly.archetype, 'pure-sprint');
    assert.equal(philly.allowsSprintFinish, true);

    const bordeaux = classifyCourseArchetype(findRoute('Bordeaux'));
    assert.equal(bordeaux.archetype, 'pure-sprint');
    assert.equal(bordeaux.allowsSprintFinish, true);

    const msr = classifyCourseArchetype(findRoute('Milano-Sanremo'));
    assert.equal(msr.archetype, 'reduced-sprint');
    assert.equal(msr.allowsSprintFinish, true);

    assert.equal(classifyCourseArchetype(findRoute('Paris-Roubaix')).archetype, 'cobbles');
    assert.equal(classifyCourseArchetype(findRoute('Tro Bro Leon')).archetype, 'cobbles');
    assert.equal(classifyCourseArchetype(findRoute('Strade')).archetype, 'cobbles');

    assert.equal(classifyCourseArchetype(findRoute('Fleche')).archetype, 'punchy-classic');
    assert.equal(classifyCourseArchetype(findRoute('Liège')).archetype, 'punchy-classic');

    const alpe = classifyCourseArchetype(findRoute('Alpe'));
    assert.equal(alpe.archetype, 'high-mountain-gc');
    assert.equal(alpe.allowsSprintFinish, false);

    const lombardia = classifyCourseArchetype(findRoute('Lombardia'));
    assert.equal(lombardia.archetype, 'high-mountain-gc');
    assert.equal(lombardia.allowsSprintFinish, false);
  });
});

describe('resolveTeamStagePlan — Visma 4-race matrix', () => {
  it('1-day Philly (pure-sprint): goes all-in for Brennan with van Aert in lead-out', () => {
    const squad = getVismaSquad();
    const [vingegaard, vanAert, brennan] = squad;
    const plan = resolveTeamStagePlan({
      squad,
      route: findRoute('Philly'),
      division: 'mens',
      isStageRace: false,
    });

    assert.equal(plan.archetype, 'pure-sprint');
    assert.equal(plan.teamStageGoal, 'sprint-stage');
    assert.equal(plan.stageLeaderId, brennan.id);
    assert.equal(plan.protectedSprinterId, brennan.id);
    assert.ok(plan.leadOutOrderIds.includes(vanAert.id));
    assert.notEqual(plan.stageLeaderId, vingegaard.id);
  });

  it('Stage Race TdF S4 Bordeaux (pure-sprint): Brennan leads stage, Vingegaard protected as secondary GC captain with at most 1 minder', () => {
    const squad = getVismaSquad();
    const [vingegaard, vanAert, brennan] = squad;
    const plan = resolveTeamStagePlan({
      squad,
      route: findRoute('Bordeaux'),
      division: 'mens',
      isStageRace: true,
    });

    assert.equal(plan.archetype, 'pure-sprint');
    assert.equal(plan.teamStageGoal, 'sprint-stage');
    assert.equal(plan.stageLeaderId, brennan.id);
    assert.equal(plan.protectedSprinterId, brennan.id);
    assert.equal(plan.secondaryLeaderId, vingegaard.id);
    assert.equal(plan.jobs[vingegaard.id], 'protect-gc');

    const gcMinders = Object.values(plan.jobs).filter((j) => j === 'protect-secondary');
    assert.ok(gcMinders.length <= 1, `Expected at most 1 GC minder, got ${gcMinders.length}`);
    assert.equal(plan.jobs[vanAert.id], 'lead-out');
  });

  it('1-day Paris-Roubaix (cobbles): van Aert leads classics-win plan', () => {
    const squad = getVismaSquad();
    const [, vanAert] = squad;
    const plan = resolveTeamStagePlan({
      squad,
      route: findRoute('Paris-Roubaix'),
      division: 'mens',
      isStageRace: false,
    });

    assert.equal(plan.archetype, 'cobbles');
    assert.equal(plan.teamStageGoal, 'classics-win');
    assert.equal(plan.stageLeaderId, vanAert.id);
  });

  it('Stage Race TdF S9 Alpe dHuez (high-mountain-gc): Vingegaard leads gc-mountain-assault with no sprint anchor', () => {
    const squad = getVismaSquad();
    const [vingegaard] = squad;
    const plan = resolveTeamStagePlan({
      squad,
      route: findRoute('Alpe'),
      division: 'mens',
      isStageRace: true,
    });

    assert.equal(plan.archetype, 'high-mountain-gc');
    assert.equal(plan.teamStageGoal, 'gc-mountain-assault');
    assert.equal(plan.stageLeaderId, vingegaard.id);
    assert.equal(plan.protectedSprinterId, undefined);
  });
});

describe('resolveTeamStagePlan — edge cases & Career domestique locking', () => {
  it('assigns stage-hunt-breakaway on 1-day flat and protect-gc on Stage Race flat when no sprinter exists', () => {
    const climbers: PlannerRiderInput[] = [
      { id: 'c1', name: 'Climber A', criticalPower: 400, weightKg: 59, wPrimeJoules: 20500, maxSprintPower: 1120, cda: 0.258, phenotype: 'Climber', rating: 88 },
      { id: 'c2', name: 'Climber B', criticalPower: 385, weightKg: 60, wPrimeJoules: 19800, maxSprintPower: 1090, cda: 0.262, phenotype: 'Climber', rating: 84 },
      { id: 'c3', name: 'Climber C', criticalPower: 375, weightKg: 61, wPrimeJoules: 19500, maxSprintPower: 1080, cda: 0.264, phenotype: 'Climber', rating: 81 },
      { id: 'c4', name: 'Climber D', criticalPower: 370, weightKg: 62, wPrimeJoules: 19200, maxSprintPower: 1070, cda: 0.268, phenotype: 'All-Rounder', rating: 79 },
    ];
    const flatRoute = findRoute('Bordeaux');

    const oneDay = resolveTeamStagePlan({ squad: climbers, route: flatRoute, division: 'mens', isStageRace: false });
    assert.equal(oneDay.teamStageGoal, 'stage-hunt-breakaway');
    assert.equal(oneDay.protectedSprinterId, undefined);

    const stageRace = resolveTeamStagePlan({ squad: climbers, route: flatRoute, division: 'mens', isStageRace: true });
    assert.equal(stageRace.teamStageGoal, 'protect-gc');
    assert.equal(stageRace.protectedSprinterId, undefined);
  });

  it('never promotes a Career locked domestique to leader and picks the archetype-appropriate teammate as leader', () => {
    const squad = getVismaSquad();
    const [vingegaard, , brennan, , hagenes] = squad;

    const flatPlan = resolveTeamStagePlan({
      squad,
      route: findRoute('Bordeaux'),
      division: 'mens',
      isStageRace: true,
      lockedPlayerId: hagenes.id,
      lockedPlayerRole: 'domestique',
    });
    assert.equal(flatPlan.roles[hagenes.id], 'domestique');
    assert.notEqual(flatPlan.stageLeaderId, hagenes.id);
    assert.equal(flatPlan.stageLeaderId, brennan.id);
    assert.ok(
      flatPlan.jobs[hagenes.id] === 'lead-out' || flatPlan.jobs[hagenes.id] === 'protect-leader' || flatPlan.jobs[hagenes.id] === 'protect-secondary',
      `Unexpected domestique job: ${flatPlan.jobs[hagenes.id]}`
    );

    const mtnPlan = resolveTeamStagePlan({
      squad,
      route: findRoute('Alpe'),
      division: 'mens',
      isStageRace: true,
      lockedPlayerId: hagenes.id,
      lockedPlayerRole: 'domestique',
    });
    assert.equal(mtnPlan.roles[hagenes.id], 'domestique');
    assert.equal(mtnPlan.stageLeaderId, vingegaard.id);
  });
});

describe('user-squad job compatibility & sprint train wiring', () => {
  it('assignDefaultJobsToSquad never assigns a domestique job to a fixed leader or a leader job to a fixed domestique', () => {
    const gcLeader = makeRiderState({
      id: 'user-gc',
      name: 'GC Captain',
      teamRole: 'leader',
      teamTarget: 'gc',
      phenotype: 'Climber',
      criticalPower: 395,
      weightKg: 58,
      maxSprintPower: 1150,
    });
    const domSprinter = makeRiderState({
      id: 'user-spr',
      name: 'Fast Dom',
      bib: 2,
      teamRole: 'domestique',
      phenotype: 'Sprinter',
      criticalPower: 425,
      weightKg: 73,
      wPrimeMax: 27000,
      wPrimeBal: 27000,
      maxSprintPower: 1600,
    });
    const domHelper = makeRiderState({
      id: 'user-hlp',
      name: 'Helper',
      bib: 3,
      teamRole: 'domestique',
      phenotype: 'Rouleur',
      criticalPower: 400,
      weightKg: 74,
      maxSprintPower: 1320,
    });
    const squad = [gcLeader, domSprinter, domHelper];
    const jobs = assignDefaultJobsToSquad(squad, findRoute('Philly'));

    const validLeaderIds = new Set<string>(getAvailableLeaderStageJobs(gcLeader.teamTarget).map((o) => o.id));
    const validDomIds = new Set<string>(getAvailableDomestiqueStageJobs(squad).map((o) => o.id));

    for (const r of squad) {
      if (isLeaderTeamRole(r.teamRole)) {
        assert.ok(validLeaderIds.has(jobs[r.id]), `Invalid leader job ${jobs[r.id]} for ${r.id}`);
      } else {
        assert.ok(validDomIds.has(jobs[r.id]), `Invalid domestique job ${jobs[r.id]} for ${r.id}`);
      }
    }
    assert.equal(jobs[domSprinter.id], 'go-for-win');
  });

  it('getLeadOutTargetLeader prefers explicit isProtectedSprinter in sprintContext even over focusedUserTeammate', () => {
    const gcLeader = makeRiderState({
      id: 'gc',
      name: 'GC Leader',
      team: 'Visma',
      teamRole: 'leader',
      teamTarget: 'gc',
      distance: 46000,
    });
    const sprinter = makeRiderState({
      id: 'spr',
      name: 'Team Sprinter',
      bib: 2,
      team: 'Visma',
      teamRole: 'domestique',
      isProtectedSprinter: true,
      phenotype: 'Sprinter',
      maxSprintPower: 1580,
      distance: 46000,
    });
    const target = getLeadOutTargetLeader({
      teamName: 'Visma',
      groupRiders: [gcLeader, sprinter],
      focusedUserTeammate: gcLeader,
      totalDistanceKm: 48.5,
    });
    assert.equal(target?.id, 'spr');
  });

  it('applyPreRaceSprintTrainSelectionToSquad preserves planner-stamped isProtectedSprinter when protectedSprinterId is undefined', () => {
    const sprinter = makeRiderState({
      id: 'user-spr',
      name: 'Sprinter',
      isUserTeam: true,
      isProtectedSprinter: true,
    });
    const helper = makeRiderState({
      id: 'user-hlp',
      name: 'Helper',
      bib: 2,
      isUserTeam: true,
      isProtectedSprinter: false,
    });
    applyPreRaceSprintTrainSelectionToSquad([sprinter, helper], undefined);
    assert.equal(sprinter.isProtectedSprinter, true);
    assert.equal(helper.isProtectedSprinter, false);
  });
});
