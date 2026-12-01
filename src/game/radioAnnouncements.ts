/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RaceCommentary } from './types.ts';

export const RADIO_ANNOUNCEMENT_DURATION_SEC = 10;
export const MAX_ACTIVE_RADIO_ANNOUNCEMENTS = 5;

export interface ActiveRadioAnnouncement {
  id: string;
  message: string;
  importance: RaceCommentary['importance'];
  remainingSec: number;
}

/**
 * Enqueues a new radio announcement below any currently visible announcements,
 * giving it an independent 10-second display countdown.
 */
export function enqueueRadioAnnouncement(
  current: ActiveRadioAnnouncement[],
  entry: Pick<RaceCommentary, 'id' | 'message' | 'importance'>,
  durationSec = RADIO_ANNOUNCEMENT_DURATION_SEC,
  maxItems = MAX_ACTIVE_RADIO_ANNOUNCEMENTS
): ActiveRadioAnnouncement[] {
  const safeDuration =
    Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : RADIO_ANNOUNCEMENT_DURATION_SEC;

  // Deduplicate: if an announcement with identical message is already visible in the active stack,
  // refresh its countdown in place instead of stacking an identical duplicate and cycling the queue!
  const existingIndex = current.findIndex(
    (item) => item.id === entry.id || item.message === entry.message
  );
  if (existingIndex !== -1) {
    const updated = [...current];
    updated[existingIndex] = {
      ...updated[existingIndex],
      id: entry.id,
      message: entry.message,
      importance: entry.importance,
      remainingSec: safeDuration,
    };
    return updated;
  }

  const next: ActiveRadioAnnouncement[] = [
    ...current,
    {
      id: entry.id,
      message: entry.message,
      importance: entry.importance,
      remainingSec: safeDuration,
    },
  ];
  if (maxItems > 0 && next.length > maxItems) {
    return next.slice(next.length - maxItems);
  }
  return next;
}

/**
 * Advances every visible radio announcement's independent countdown by dtSeconds
 * and removes any announcements whose 10-second window has expired.
 */
export function tickRadioAnnouncements(
  current: ActiveRadioAnnouncement[],
  dtSeconds: number
): ActiveRadioAnnouncement[] {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || current.length === 0) {
    return current;
  }
  const next: ActiveRadioAnnouncement[] = [];
  for (const item of current) {
    const remainingSec = item.remainingSec - dtSeconds;
    if (remainingSec > 0) {
      next.push({
        ...item,
        remainingSec,
      });
    }
  }
  return next;
}

export const PLAYER_ATTACK_ANNOUNCE_MIN_DURATION_SEC = 3.0;

export interface PlayerAttackAnnounceTracker {
  sustainedAttackSec: number;
  announcedCurrentSurge: boolean;
}

export function createPlayerAttackAnnounceTracker(): PlayerAttackAnnounceTracker {
  return {
    sustainedAttackSec: 0,
    announcedCurrentSurge: false,
  };
}

/**
 * Gates player attack radio announcements + chime so momentary power spikes (< 3s)
 * do not trigger announcements, while the rider's tactical attack role still activates
 * immediately for AI reactions.
 */
export function stepPlayerAttackAnnounceGate(
  state: PlayerAttackAnnounceTracker,
  params: {
    isAttacking: boolean;
    dtSeconds: number;
    attackCooldownSec: number;
    minDurationSec?: number;
  }
): {
  nextState: PlayerAttackAnnounceTracker;
  shouldAnnounce: boolean;
} {
  if (!params.isAttacking) {
    if (state.sustainedAttackSec === 0 && !state.announcedCurrentSurge) {
      return { nextState: state, shouldAnnounce: false };
    }
    return {
      nextState: createPlayerAttackAnnounceTracker(),
      shouldAnnounce: false,
    };
  }

  const dt = Number.isFinite(params.dtSeconds) && params.dtSeconds > 0 ? params.dtSeconds : 0;
  const sustainedAttackSec = state.sustainedAttackSec + dt;
  const minDurationSec =
    typeof params.minDurationSec === 'number' &&
    Number.isFinite(params.minDurationSec) &&
    params.minDurationSec > 0
      ? params.minDurationSec
      : PLAYER_ATTACK_ANNOUNCE_MIN_DURATION_SEC;

  if (
    !state.announcedCurrentSurge &&
    sustainedAttackSec >= minDurationSec &&
    params.attackCooldownSec <= 0
  ) {
    return {
      nextState: {
        sustainedAttackSec,
        announcedCurrentSurge: true,
      },
      shouldAnnounce: true,
    };
  }

  return {
    nextState: {
      sustainedAttackSec,
      announcedCurrentSurge: state.announcedCurrentSurge,
    },
    shouldAnnounce: false,
  };
}
