/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAYER_ATTACK_ANNOUNCE_MIN_DURATION_SEC,
  RADIO_ANNOUNCEMENT_DURATION_SEC,
  ActiveRadioAnnouncement,
  createPlayerAttackAnnounceTracker,
  enqueueRadioAnnouncement,
  stepPlayerAttackAnnounceGate,
  tickRadioAnnouncements,
} from './radioAnnouncements.ts';

test('enqueueRadioAnnouncement gives each announcement its own 10s countdown and stacks newer ones below previous ones', () => {
  assert.equal(RADIO_ANNOUNCEMENT_DURATION_SEC, 10);

  let queue: ActiveRadioAnnouncement[] = [];
  queue = enqueueRadioAnnouncement(queue, {
    id: 'a1',
    message: 'First radio call',
    importance: 'normal',
  });
  assert.equal(queue.length, 1);
  assert.equal(queue[0].remainingSec, 10);

  // Advance 4 seconds, then enqueue a second announcement
  queue = tickRadioAnnouncements(queue, 4);
  queue = enqueueRadioAnnouncement(queue, {
    id: 'a2',
    message: 'Second radio call',
    importance: 'attack',
  });

  // Order is oldest first (top) -> newest below previous one
  assert.equal(queue.length, 2);
  assert.equal(queue[0].id, 'a1');
  assert.equal(queue[0].remainingSec, 6);
  assert.equal(queue[1].id, 'a2');
  assert.equal(queue[1].remainingSec, 10);

  // Advance another 6 seconds: first disappears at 10s total, second still has 4s left
  queue = tickRadioAnnouncements(queue, 6);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, 'a2');
  assert.equal(queue[0].remainingSec, 4);

  // Advance final 4 seconds: second disappears too
  queue = tickRadioAnnouncements(queue, 4);
  assert.equal(queue.length, 0);
});

test('tickRadioAnnouncements leaves queue untouched when paused (dt <= 0) and deduplicates identical ids', () => {
  let queue: ActiveRadioAnnouncement[] = [];
  queue = enqueueRadioAnnouncement(queue, {
    id: 'dup',
    message: 'Attack on climb',
    importance: 'climb',
  });
  queue = tickRadioAnnouncements(queue, 3);
  queue = enqueueRadioAnnouncement(queue, {
    id: 'dup',
    message: 'Attack on climb',
    importance: 'climb',
  });
  assert.equal(queue.length, 1);
  assert.equal(queue[0].remainingSec, 10);

  const paused = tickRadioAnnouncements(queue, 0);
  assert.equal(paused[0].remainingSec, 10);

  // Deduplicates identical announcement text even if emitted with a fresh timestamp/id
  queue = tickRadioAnnouncements(queue, 4);
  queue = enqueueRadioAnnouncement(queue, {
    id: 'dup-new-id',
    message: 'Attack on climb',
    importance: 'climb',
  });
  assert.equal(queue.length, 1);
  assert.equal(queue[0].remainingSec, 10);
});

test('stepPlayerAttackAnnounceGate suppresses <3s power spikes and resets on intermittent drops', () => {
  assert.equal(PLAYER_ATTACK_ANNOUNCE_MIN_DURATION_SEC, 3.0);
  let gate = createPlayerAttackAnnounceTracker();

  // 2.5s power spike -> no announcement
  for (let i = 0; i < 25; i++) {
    const res = stepPlayerAttackAnnounceGate(gate, {
      isAttacking: true,
      dtSeconds: 0.1,
      attackCooldownSec: 0,
    });
    gate = res.nextState;
    assert.equal(res.shouldAnnounce, false);
  }
  assert.ok(gate.sustainedAttackSec >= 2.49 && gate.sustainedAttackSec <= 2.51);

  // Drop below attack threshold -> timer resets to 0
  const drop = stepPlayerAttackAnnounceGate(gate, {
    isAttacking: false,
    dtSeconds: 0.1,
    attackCooldownSec: 0,
  });
  gate = drop.nextState;
  assert.equal(drop.shouldAnnounce, false);
  assert.equal(gate.sustainedAttackSec, 0);
  assert.equal(gate.announcedCurrentSurge, false);

  // Another 2.0s spike right after -> still does not announce (no carryover)
  for (let i = 0; i < 20; i++) {
    const res = stepPlayerAttackAnnounceGate(gate, {
      isAttacking: true,
      dtSeconds: 0.1,
      attackCooldownSec: 0,
    });
    gate = res.nextState;
    assert.equal(res.shouldAnnounce, false);
  }
});

test('stepPlayerAttackAnnounceGate fires once at 3.0s sustained attack, avoids mid-surge duplicates, and respects cooldown', () => {
  let gate = createPlayerAttackAnnounceTracker();
  let cooldown = 0;
  let announceCount = 0;

  // Hold attack for 25s continuously (longer than 20s cooldown) -> should announce exactly once at t=3.0s
  for (let step = 1; step <= 250; step++) {
    cooldown = Math.max(0, cooldown - 0.1);
    const res = stepPlayerAttackAnnounceGate(gate, {
      isAttacking: true,
      dtSeconds: 0.1,
      attackCooldownSec: cooldown,
    });
    gate = res.nextState;
    if (res.shouldAnnounce) {
      announceCount += 1;
      cooldown = 20;
      assert.ok(step >= 30 && step <= 31, `Expected trigger at 3.0s, got step ${step}`);
    }
  }
  assert.equal(announceCount, 1);

  // Ease off -> resets gate, then attack while cooldown still active -> suppressed until cooldown hits 0
  gate = stepPlayerAttackAnnounceGate(gate, {
    isAttacking: false,
    dtSeconds: 0.1,
    attackCooldownSec: 10,
  }).nextState;

  const blocked = stepPlayerAttackAnnounceGate(gate, {
    isAttacking: true,
    dtSeconds: 3.5,
    attackCooldownSec: 5,
  });
  assert.equal(blocked.shouldAnnounce, false);
  assert.equal(blocked.nextState.announcedCurrentSurge, false);

  // Once cooldown expires while still sustaining the attack -> announces once
  const unblocked = stepPlayerAttackAnnounceGate(blocked.nextState, {
    isAttacking: true,
    dtSeconds: 0.1,
    attackCooldownSec: 0,
  });
  assert.equal(unblocked.shouldAnnounce, true);
  assert.equal(unblocked.nextState.announcedCurrentSurge, true);
});

