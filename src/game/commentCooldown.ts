/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RiderState } from './types.ts';

/**
 * Minimum race-time cooldown (in seconds) before any rider can repeat the same comment.
 */
export const COMMENT_COOLDOWN_SECONDS = 120;

interface RaceCommentTracker {
  elapsedSeconds: number;
  lastSpokenAtByComment: Map<string, number>;
}

const raceCommentTrackers = new WeakMap<RiderState[], RaceCommentTracker>();

function getOrCreateTracker(allRiders: RiderState[]): RaceCommentTracker {
  let tracker = raceCommentTrackers.get(allRiders);
  if (!tracker) {
    tracker = {
      elapsedSeconds: 0,
      lastSpokenAtByComment: new Map<string, number>(),
    };
    raceCommentTrackers.set(allRiders, tracker);
  }
  return tracker;
}

function normalizeCommentKey(comment: string): string {
  return comment.trim();
}

/**
 * Sets the authoritative race clock (in seconds) used for comment cooldown tracking.
 */
export function setRaceCommentTime(allRiders: RiderState[], raceTimeSeconds: number): void {
  if (!Number.isFinite(raceTimeSeconds)) return;
  const tracker = getOrCreateTracker(allRiders);
  tracker.elapsedSeconds = Math.max(0, raceTimeSeconds);
}

/**
 * Advances the comment cooldown race clock by dtSeconds (used once per simulation tick).
 */
export function advanceRaceCommentTime(allRiders: RiderState[], dtSeconds: number): void {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
  const tracker = getOrCreateTracker(allRiders);
  tracker.elapsedSeconds += dtSeconds;
}

/**
 * Resets all comment cooldowns for a given race roster array.
 */
export function resetRaceCommentCooldowns(allRiders: RiderState[], raceTimeSeconds: number = 0): void {
  raceCommentTrackers.set(allRiders, {
    elapsedSeconds: Math.max(0, raceTimeSeconds),
    lastSpokenAtByComment: new Map<string, number>(),
  });
}

/**
 * Returns the current race clock (seconds) tracked for this peloton array.
 */
export function getRaceCommentTime(allRiders: RiderState[]): number {
  return getOrCreateTracker(allRiders).elapsedSeconds;
}

/**
 * Returns true if the given comment text is off its 2-minute race-time cooldown.
 */
export function isRaceCommentAvailable(allRiders: RiderState[], comment: string): boolean {
  const key = normalizeCommentKey(comment);
  if (!key) return false;
  const tracker = getOrCreateTracker(allRiders);
  const lastAt = tracker.lastSpokenAtByComment.get(key);
  if (lastAt === undefined) return true;
  return tracker.elapsedSeconds - lastAt >= COMMENT_COOLDOWN_SECONDS;
}

/**
 * Attempts to claim a comment on behalf of any rider in the race.
 * Returns true and starts the 2-minute (120s) race-time cooldown if allowed; returns false if still on cooldown.
 */
export function tryClaimRaceComment(allRiders: RiderState[], comment: string): boolean {
  const key = normalizeCommentKey(comment);
  if (!key) return false;
  const tracker = getOrCreateTracker(allRiders);
  const lastAt = tracker.lastSpokenAtByComment.get(key);
  if (lastAt !== undefined && tracker.elapsedSeconds - lastAt < COMMENT_COOLDOWN_SECONDS) {
    return false;
  }
  tracker.lastSpokenAtByComment.set(key, tracker.elapsedSeconds);
  return true;
}

/**
 * Picks an available (off-cooldown) comment from a list of candidates and claims its cooldown,
 * or returns null if every candidate comment was made within the last 2 minutes of race time.
 */
export function pickAndClaimRaceComment(
  allRiders: RiderState[],
  candidates: string[],
  randomFn: () => number = Math.random
): string | null {
  const available = candidates.filter((c) => isRaceCommentAvailable(allRiders, c));
  if (available.length === 0) return null;
  const chosen = available[Math.floor(randomFn() * available.length) % available.length];
  return tryClaimRaceComment(allRiders, chosen) ? chosen : null;
}
