/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignUciBibNumbers,
  extractJerseySurname,
  formatTeamJerseyShortName,
  hasValidUciBibNumbers,
  type UciBibAssignable,
} from './uciBibs.ts';
import { shouldShowMinimalRiderTag } from './render3d/overlayHud3d.ts';
import type { RiderState } from './types.ts';

test('assignUciBibNumbers assigns authentic team-prefix UCI bibs (11..19, 21..29, 101..109) with leaders on X1', () => {
  const riders: UciBibAssignable[] = [
    { id: 'u2', name: 'Adam Yates', bib: 2, isUserTeam: true, team: 'UAE Team Emirates - XRG', teamRole: 'domestique', rating: 86 },
    { id: 'u1', name: 'Tadej Pogacar', bib: 1, isPlayer: true, isUserTeam: true, team: 'UAE Team Emirates - XRG', teamRole: 'leader', rating: 95 },
    { id: 'u3', name: 'Juan Ayuso', bib: 3, isUserTeam: true, team: 'UAE Team Emirates - XRG', teamRole: 'secondary-leader', rating: 88 },
    { id: 'v2', name: 'Matteo Jorgenson', bib: 4, team: 'Team Visma | Lease a Bike', teamRole: 'domestique', rating: 87 },
    { id: 'v1', name: 'Jonas Vingegaard', bib: 5, team: 'Team Visma | Lease a Bike', teamRole: 'leader', rating: 94 },
    { id: 'a1', name: 'Mathieu van der Poel', bib: 6, team: 'Alpecin - Premier Tech', teamRole: 'leader', rating: 92 },
  ];

  assignUciBibNumbers(riders);

  assert.equal(hasValidUciBibNumbers(riders), true);
  // Player's team gets prefix 1 (11, 12, 13) ordered by role: leader -> secondary-leader -> domestique
  assert.equal(riders.find((r) => r.id === 'u1')!.bib, 11);
  assert.equal(riders.find((r) => r.id === 'u3')!.bib, 12);
  assert.equal(riders.find((r) => r.id === 'u2')!.bib, 13);

  // Visma gets prefix 2 (21 = leader, 22 = domestique)
  assert.equal(riders.find((r) => r.id === 'v1')!.bib, 21);
  assert.equal(riders.find((r) => r.id === 'v2')!.bib, 22);

  // Alpecin gets prefix 3 (31 = leader)
  assert.equal(riders.find((r) => r.id === 'a1')!.bib, 31);
});

test('assignUciBibNumbers scales to 12+ teams (double-digit prefixes 101, 111) and handles >9 riders per team cleanly', () => {
  const riders: UciBibAssignable[] = [];
  // 12 teams of 2 riders
  for (let t = 0; t < 12; t++) {
    for (let m = 0; m < 2; m++) {
      riders.push({
        id: `t${t}-m${m}`,
        name: `Rider ${t}-${m}`,
        bib: 1,
        isPlayer: t === 0 && m === 0,
        team: `Squad ${String(t).padStart(2, '0')}`,
        rating: 90 - t - m,
      });
    }
  }
  assignUciBibNumbers(riders);
  assert.equal(hasValidUciBibNumbers(riders), true);
  // Team 10..12 must have 3-digit bibs (101, 111, 121)
  const maxBib = Math.max(...riders.map((r) => r.bib));
  assert.equal(maxBib, 122);

  // Overflow: single team with 14 riders splits cleanly into 11..19 and 21..25 (never ending in 0)
  const bigSquad: UciBibAssignable[] = Array.from({ length: 14 }, (_, idx) => ({
    id: `g-${idx}`,
    name: `Group Rider ${idx}`,
    bib: 1,
    isPlayer: idx === 0,
    team: 'Same Squad',
    rating: 85 - idx,
  }));
  assignUciBibNumbers(bigSquad);
  assert.equal(hasValidUciBibNumbers(bigSquad), true);
  assert.deepEqual(
    bigSquad.map((r) => r.bib).sort((a, b) => a - b),
    [11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25]
  );
});

test('formatTeamJerseyShortName & extractJerseySurname produce concise crisp back-of-jersey prints', () => {
  assert.equal(formatTeamJerseyShortName('UAE Team Emirates - XRG'), 'UAE');
  assert.equal(formatTeamJerseyShortName('Team Visma | Lease a Bike'), 'VISMA');
  assert.equal(formatTeamJerseyShortName('Alpecin - Premier Tech'), 'ALPECIN');
  assert.equal(formatTeamJerseyShortName('Lidl - Trek'), 'LIDL-TREK');
  assert.equal(formatTeamJerseyShortName('Red Bull - BORA - hansgrohe'), 'RED BULL');
  assert.equal(formatTeamJerseyShortName('Some Team', 'BEL', 'world-championships'), 'BELGIUM');

  assert.equal(extractJerseySurname('Mathieu van der Poel'), 'VAN DER POEL');
  assert.equal(extractJerseySurname('Wout van Aert'), 'VAN AERT');
  assert.equal(extractJerseySurname('Tadej Pogačar'), 'POGAČAR');
  assert.equal(extractJerseySurname('Isaac Del Toro'), 'DEL TORO');
});

test('shouldShowMinimalRiderTag keeps high-signal riders and suppresses regular pack riders', () => {
  const baseRider = {
    id: 'r-1',
    name: 'Regular Rider',
    bib: 42,
    isPlayer: false,
    isUserTeam: false,
    power: 280,
    criticalPower: 380,
  } as RiderState;

  // Regular pack rider: hidden (read directly from 3D jersey back)
  assert.equal(shouldShowMinimalRiderTag(baseRider, null, 'chase'), false);

  // Player: shown in chase, suppressed in first-person
  const player = { ...baseRider, id: 'p', isPlayer: true };
  assert.equal(shouldShowMinimalRiderTag(player, null, 'chase'), true);
  assert.equal(shouldShowMinimalRiderTag(player, null, 'first-person'), false);

  // Teammate, classification jersey leader, attacking, pulling, bonked: all shown
  assert.equal(shouldShowMinimalRiderTag({ ...baseRider, isUserTeam: true }, null, 'chase'), true);
  assert.equal(shouldShowMinimalRiderTag({ ...baseRider, activeJersey: 'gc' }, null, 'chase'), true);
  assert.equal(shouldShowMinimalRiderTag({ ...baseRider, targetRole: 'attack' }, null, 'chase'), true);
  assert.equal(shouldShowMinimalRiderTag({ ...baseRider, pacelinePhase: 'pulling' }, null, 'chase'), true);
  assert.equal(shouldShowMinimalRiderTag({ ...baseRider, isBonked: true }, null, 'chase'), true);
});
