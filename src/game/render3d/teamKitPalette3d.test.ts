/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PRO_ROSTER } from '../rosterData.ts';
import { WOMENS_PRO_ROSTER } from '../womensRosterData.ts';
import type { RiderState } from '../types.ts';
import {
  getRankedTeamKit3DTable,
  resolveRiderKitColors3D,
  LAMBERT_DARK_FLOOR_HEX,
  LAMBERT_WHITE_CEIL_HEX,
  MIN_SIGNATURE_OKLAB_DIST,
  oklabDistance,
  type RiderKitColors,
} from './teamKitPalette3d.ts';

function srgbHexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = toLin(parseInt(clean.slice(0, 2), 16));
  const g = toLin(parseInt(clean.slice(2, 4), 16));
  const b = toLin(parseInt(clean.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function makeDummyRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'test-rider',
    name: 'Test Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    team: 'UAE Team Emirates - XRG',
    jerseyColor: '#ffffff',
    accentColor: '#dc2626',
    helmetColor: '#18181b',
    skinTone: '#e5b899',
    weightKg: 66,
    bikeWeightKg: 7.4,
    criticalPower: 380,
    wPrimeMax: 20000,
    cdaBase: 0.3,
    maxSprintPower: 1200,
    distance: 0,
    speed: 10,
    power: 300,
    cadence: 90,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    heartRate: 140,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 300,
    draftBenefit: 0,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 100,
    pedalAngle: 0,
    laneOffset: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

function makeKitScratch(): RiderKitColors {
  return {
    jersey: new THREE.Color(),
    accent: new THREE.Color(),
    sleeve: new THREE.Color(),
    bib: new THREE.Color(),
    helmet: new THREE.Color(),
    skin: new THREE.Color(),
    sock: new THREE.Color(),
  };
}

test('covers all 34 mens teams and 28 womens teams sorted descending by team rating', () => {
  const uniqueMens = new Set(PRO_ROSTER.map((r) => r.team));
  const uniqueWomens = new Set(WOMENS_PRO_ROSTER.map((r) => r.team));

  const mensTable = getRankedTeamKit3DTable('mens');
  const womensTable = getRankedTeamKit3DTable('womens');

  assert.equal(mensTable.length, uniqueMens.size);
  assert.equal(mensTable.length, 34);
  assert.equal(womensTable.length, uniqueWomens.size);
  assert.equal(womensTable.length, 28);

  assert.equal(mensTable[0]?.team, 'UAE Team Emirates - XRG');
  assert.equal(womensTable[0]?.team, 'CANYON//SRAM');

  for (let i = 1; i < mensTable.length; i++) {
    assert.equal(mensTable[i]!.rank, i + 1);
    assert.ok(
      mensTable[i - 1]!.avgRating >= mensTable[i]!.avgRating,
      `mens rank ${i} >= rank ${i + 1}`
    );
  }
  for (let i = 1; i < womensTable.length; i++) {
    assert.equal(womensTable[i]!.rank, i + 1);
    assert.ok(
      womensTable[i - 1]!.avgRating >= womensTable[i]!.avgRating,
      `womens rank ${i} >= rank ${i + 1}`
    );
  }
});

test('flagship top-rated teams preserve authentic primary colorways while clashing lower teams shift cleanly', () => {
  const mens = getRankedTeamKit3DTable('mens');
  const womens = getRankedTeamKit3DTable('womens');

  for (const name of [
    'UAE Team Emirates - XRG',
    'Netcompany INEOS',
    'Lidl - Trek',
    'Red Bull - BORA - hansgrohe',
    'Team Visma | Lease a Bike',
  ]) {
    const entry = mens.find((t) => t.team === name);
    assert.ok(entry, `missing mens top team ${name}`);
    assert.equal(entry.shiftedToAlternate, false, `${name} must retain primary palette`);
  }

  for (const name of [
    'CANYON//SRAM',
    'FDJ United - SUEZ',
    'Team SD Worx - Protime',
  ]) {
    const entry = womens.find((t) => t.team === name);
    assert.ok(entry, `missing womens top team ${name}`);
    assert.equal(entry.shiftedToAlternate, false, `${name} must retain primary palette`);
  }

  // Every mens team achieves >= MIN_SIGNATURE_OKLAB_DIST separation from higher-ranked rivals
  for (let i = 1; i < mens.length; i++) {
    assert.ok(
      mens[i]!.minOklabDistanceToHigherRank >= MIN_SIGNATURE_OKLAB_DIST,
      `${mens[i]!.team} OKLab separation ${mens[i]!.minOklabDistanceToHigherRank} < ${MIN_SIGNATURE_OKLAB_DIST}`
    );
  }
  for (let i = 1; i < womens.length; i++) {
    assert.ok(
      womens[i]!.minOklabDistanceToHigherRank >= 0.125,
      `${womens[i]!.team} OKLab separation ${womens[i]!.minOklabDistanceToHigherRank} < 0.125`
    );
  }

  // Known clashing squads shift cleanly with informative shiftNote
  const alpecin = mens.find((t) => t.team === 'Alpecin - Premier Tech');
  const euskaltel = mens.find((t) => t.team === 'Euskaltel - Euskadi');
  const agDevo = womens.find((t) => t.team === 'AG Insurance Soudal Devo Team');
  assert.equal(alpecin?.shiftedToAlternate, true);
  assert.equal(euskaltel?.shiftedToAlternate, true);
  assert.equal(agDevo?.shiftedToAlternate, true);
  assert.ok((alpecin?.shiftNote.length ?? 0) > 10);
});

test('all resolved 3D colors respect Lambert dark floor >= #1f242e, glare ceiling <= #eef2f6, and readable sock brightness', () => {
  const floorLum = srgbHexLuminance(LAMBERT_DARK_FLOOR_HEX);
  const ceilLum = srgbHexLuminance(LAMBERT_WHITE_CEIL_HEX);

  for (const entry of getRankedTeamKit3DTable()) {
    for (const slot of ['jersey', 'accent', 'sleeve', 'bib', 'helmet'] as const) {
      const hex = entry[slot];
      const lum = srgbHexLuminance(hex);
      assert.ok(
        lum >= floorLum - 1e-4,
        `${entry.team} ${slot} (${hex}) lum=${lum.toFixed(4)} < floor=${floorLum.toFixed(4)}`
      );
      assert.ok(
        lum <= ceilLum + 1e-4,
        `${entry.team} ${slot} (${hex}) lum=${lum.toFixed(4)} > ceil=${ceilLum.toFixed(4)}`
      );
    }
    const sockLum = srgbHexLuminance(entry.sock);
    assert.ok(
      sockLum >= 0.45,
      `${entry.team} sock (${entry.sock}) too dark for cycling shoe vertex multiplier`
    );
    // Chest/back stripe must have visible contrast against jersey torso
    assert.ok(
      oklabDistance(entry.jersey, entry.accent) >= 0.14,
      `${entry.team} chest band ${entry.accent} lacks contrast against jersey ${entry.jersey}`
    );
  }
});

test('resolveRiderKitColors3D preserves target Color references and honors classification & championship kits', () => {
  const out = makeKitScratch();
  const refs = { ...out };

  // 1. Pro team resolution
  resolveRiderKitColors3D(makeDummyRider({ team: 'Lidl - Trek' }), out);
  assert.equal(out.jersey, refs.jersey);
  assert.equal(out.accent, refs.accent);
  assert.equal(out.sleeve, refs.sleeve);
  assert.equal('#'.concat(out.jersey.getHexString()), '#dc2626');
  assert.equal('#'.concat(out.accent.getHexString()), '#facc15');
  assert.equal('#'.concat(out.sleeve.getHexString()), '#1e3a8a');

  // 2. Active GC yellow jersey overrides team colors
  resolveRiderKitColors3D(
    makeDummyRider({ team: 'Lidl - Trek', activeJersey: 'gc' }),
    out
  );
  assert.equal('#'.concat(out.jersey.getHexString()), '#facc15');

  // 3. National/World Championships preserve flag kit rather than overwriting with pro team colors
  resolveRiderKitColors3D(
    makeDummyRider({
      team: 'UAE Team Emirates - XRG',
      raceMode: 'national-championships',
      jerseyColor: '#2563eb',
      accentColor: '#ffffff',
      helmetColor: '#000000',
    }),
    out
  );
  assert.equal('#'.concat(out.jersey.getHexString()), '#2563eb');
  assert.equal('#'.concat(out.accent.getHexString()), '#eef2f6');
  assert.ok(srgbHexLuminance('#'.concat(out.helmet.getHexString())) >= srgbHexLuminance('#1f242e') - 1e-4);
});
