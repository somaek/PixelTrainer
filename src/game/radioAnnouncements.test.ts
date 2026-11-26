/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RADIO_ANNOUNCEMENT_DURATION_SEC,
  ActiveRadioAnnouncement,
  enqueueRadioAnnouncement,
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

