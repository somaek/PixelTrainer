/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { OverlayHud3D } from './overlayHud3d.ts';
import type { PelotonGroup, RiderState } from '../types.ts';
import type { RiderHeadAnchor3D } from './pelotonRenderer3d.ts';

interface RecordedTextDraw {
  text: string;
  x: number;
  y: number;
}

function createMockCanvasAndRecorder() {
  const drawnTexts: RecordedTextDraw[] = [];
  const ctx = {
    font: 'bold 10px monospace',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'middle',
    setTransform: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    setLineDash: () => {},
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText: (text: string, x: number, y: number) => {
      drawnTexts.push({ text: String(text), x, y });
    },
  } as unknown as CanvasRenderingContext2D;

  const canvas = {
    width: 960,
    height: 540,
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
  } as unknown as HTMLCanvasElement;

  return { canvas, drawnTexts };
}

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: overrides.id ?? 'rider-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 11,
    team: overrides.team ?? 'Test Team',
    archetype: 'all-rounder',
    jerseyColor: '#38bdf8',
    rating: 82,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    maxSprintPower: 1100,
    glycogenPercent: 95,
    weightKg: 70,
    isPlayer: false,
    isUserTeam: false,
    targetRole: 'draft',
    distance: 1000,
    speed: 12,
    lateralOffset: 0,
    lateralLane: 0,
    power: 280,
    cadence: 90,
    heartRate: 150,
    fatigue: 0,
    isBonked: false,
    bonkTimer: 0,
    draftBenefit: 0.25,
    currentGradient: 0,
    finishTime: null,
    finishRank: null,
    hasFinished: false,
    ...overrides,
  } as RiderState;
}

function makeAnchor(
  rider: RiderState,
  x: number,
  y: number,
  z: number
): RiderHeadAnchor3D {
  return { rider, x, y, z };
}

function makeCameraFacingNegativeZ(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(50, 960 / 540, 0.2, 1000);
  cam.position.set(0, 2.2, 0);
  cam.lookAt(0, 1.5, -20);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

test('OverlayHud3D skips Vector3.project for behind-camera and out-of-range riders', () => {
  const { canvas, drawnTexts } = createMockCanvasAndRecorder();
  const hud = new OverlayHud3D();
  hud.mount(canvas);
  hud.resize(960, 540, 1);

  const camera = makeCameraFacingNegativeZ();

  const player = makeRider({ id: 'p', name: 'Player One', isPlayer: true, bib: 11 });
  const behind = makeRider({ id: 'b', name: 'Behind Mate', isUserTeam: true, bib: 12 });
  const tooFar = makeRider({ id: 'f', name: 'Distant Mate', isUserTeam: true, bib: 13 });

  const anchors: RiderHeadAnchor3D[] = [
    makeAnchor(player, 0, 1.6, -10), // strictly in front (-Z), within range
    makeAnchor(behind, 0, 1.6, 12), // strictly behind camera (+Z)
    makeAnchor(tooFar, 0, 1.6, -65), // in front but > MAX_TAG_DIST_M (38m) for non-primary
  ];

  let projectCalls = 0;
  const origProject = THREE.Vector3.prototype.project;
  THREE.Vector3.prototype.project = function patchedProject(cam: THREE.Camera) {
    projectCalls++;
    return origProject.call(this, cam);
  };

  try {
    hud.render(camera, anchors, anchors.length, player, [], {
      enabled: true,
      cameraMode: 'chase',
      maxVisibleNameTags: 24,
    });
  } finally {
    THREE.Vector3.prototype.project = origProject;
  }

  assert.equal(projectCalls, 1, 'Only the in-front, in-range rider should call Vector3.project');
  assert.ok(drawnTexts.some((d) => d.text.includes('One (YOU)')));
  assert.ok(!drawnTexts.some((d) => d.text.includes('Mate')));
  hud.dispose();
});

test('OverlayHud3D prioritizes player > teammate > GC leader > breakaway > closest attack under maxVisibleNameTags cap', () => {
  const { canvas, drawnTexts } = createMockCanvasAndRecorder();
  const hud = new OverlayHud3D();
  hud.mount(canvas);
  hud.resize(960, 540, 1);

  const camera = makeCameraFacingNegativeZ();

  const player = makeRider({ id: 'p', name: 'Alpha Player', isPlayer: true, bib: 11 });
  const mate = makeRider({ id: 'm', name: 'Bravo Mate', isUserTeam: true, bib: 12 });
  const gcLeader = makeRider({
    id: 'gc',
    name: 'Charlie Yellow',
    activeJersey: 'gc',
    bib: 21,
  });
  const breakawayRider = makeRider({
    id: 'brk',
    name: 'Delta Break',
    bib: 31,
  });
  const attackerNear = makeRider({
    id: 'att-near',
    name: 'Echo Attacker',
    targetRole: 'attack',
    bib: 41,
  });

  // Spread laterally well apart so AABB overlap culling does not drop any candidate
  const anchors: RiderHeadAnchor3D[] = [
    makeAnchor(attackerNear, -12, 1.6, -18),
    makeAnchor(breakawayRider, -6, 1.6, -20),
    makeAnchor(gcLeader, 0, 1.6, -22),
    makeAnchor(mate, 6, 1.6, -24),
    makeAnchor(player, 12, 1.6, -26),
  ];

  const groups: PelotonGroup[] = [
    {
      id: 'g1',
      name: 'Breakaway',
      riderIds: ['brk'],
      leaderId: 'brk',
      avgSpeed: 13,
      leadDistance: 1200,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
    {
      id: 'g2',
      name: 'Peloton',
      riderIds: ['p', 'm', 'gc', 'att-near', 'x1', 'x2'],
      leaderId: 'gc',
      avgSpeed: 12,
      leadDistance: 1000,
      gapToNextAheadMeters: 200,
      gapToNextAheadSeconds: 16,
    },
  ];

  // Cap at 4 tags -> should keep Player, Mate, GC Leader, and Breakaway, dropping Attacker
  hud.render(camera, anchors, anchors.length, player, [], {
    enabled: true,
    cameraMode: 'chase',
    groups,
    maxVisibleNameTags: 4,
  });

  const texts = drawnTexts.map((d) => d.text);
  assert.ok(texts.some((t) => t.includes('Player (YOU)')), 'Player must appear');
  assert.ok(texts.some((t) => t.includes('Mate')), 'Teammate must appear');
  assert.ok(texts.some((t) => t.includes('Yellow')), 'GC Leader must appear');
  assert.ok(texts.some((t) => t.includes('Break')), 'Breakaway rider must appear');
  assert.ok(
    !texts.some((t) => t.includes('Attacker')),
    'Lowest-priority attacker should be omitted when capped at 4'
  );

  hud.dispose();
});

test('OverlayHud3D updates projected tag coordinates every frame while throttling text/status changes (~10 Hz)', () => {
  const { canvas, drawnTexts } = createMockCanvasAndRecorder();
  const hud = new OverlayHud3D();
  hud.mount(canvas);
  hud.resize(960, 540, 1);

  const camera = makeCameraFacingNegativeZ();
  const mate = makeRider({
    id: 'm1',
    name: 'Sepp Kuss',
    isUserTeam: true,
    pacelinePhase: 'following',
    bib: 14,
  });
  const anchor = makeAnchor(mate, -2, 1.6, -12);

  let fakeNow = 1000;
  const origNow = performance.now.bind(performance);
  performance.now = () => fakeNow;

  try {
    // Frame 1 at t=1000ms: no status pill
    hud.render(camera, [anchor], 1, null, [], { enabled: true });
    const kuss1 = drawnTexts.find((d) => d.text === 'Kuss');
    assert.ok(kuss1, 'Initial name card drawn');
    assert.equal(drawnTexts.some((d) => d.text === 'PULLING'), false);

    // Frame 2 at t=1016ms (+16ms): anchor moves right & status changes -> position updates immediately, text stays throttled
    drawnTexts.length = 0;
    fakeNow = 1016;
    anchor.x = 2;
    mate.pacelinePhase = 'pulling';
    hud.render(camera, [anchor], 1, null, [], { enabled: true });
    const kuss2 = drawnTexts.find((d) => d.text === 'Kuss');
    assert.ok(kuss2, 'Updated frame draws rider card');
    assert.ok(kuss2.x > kuss1.x, 'Screen X coordinate must update immediately on next frame');
    assert.equal(
      drawnTexts.some((d) => d.text === 'PULLING'),
      false,
      'Status text change within <95ms should be throttled cleanly'
    );

    // Frame 3 at t=1120ms (+120ms >= 95ms): throttled text metadata refreshes
    drawnTexts.length = 0;
    fakeNow = 1120;
    hud.render(camera, [anchor], 1, null, [], { enabled: true });
    assert.equal(
      drawnTexts.some((d) => d.text === 'PULLING'),
      true,
      'Status text must refresh once ~95ms interval elapses'
    );
  } finally {
    performance.now = origNow;
    hud.dispose();
  }
});
