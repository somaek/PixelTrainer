/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RiderState, TacticalRole } from './types.ts';

export function getEmojiCooldownSeconds(
  emoji: string,
  raceMode?: RiderState['raceMode']
): number {
  if (emoji === '😠' || emoji === '😤') {
    return raceMode === 'team' ? 20.0 : 30.0;
  }
  if (emoji === '🟢' || emoji === '🔴' || emoji === '🟡') {
    return 12.0;
  }
  if (emoji === '⚡' || emoji === '🎯' || emoji === '↩️' || emoji === '🪨' || emoji === '⏱️') {
    return 20.0;
  }
  return 30.0;
}

export function getEmojiDisplayDurationSeconds(
  emoji: string,
  raceMode?: RiderState['raceMode']
): number {
  if (emoji === '😠' || emoji === '😤') {
    return raceMode === 'team' ? 2.0 : 1.5;
  }
  if (emoji === '⚡' || emoji === '🟢' || emoji === '🔴' || emoji === '🟡' || emoji === '🪨' || emoji === '⏱️') {
    return 2.0;
  }
  return 1.8;
}

export function tickRiderEmojiCooldowns(rider: RiderState, dtSeconds: number): void {
  if (!rider.emojiCooldowns || dtSeconds <= 0) return;
  for (const key of Object.keys(rider.emojiCooldowns)) {
    const next = rider.emojiCooldowns[key] - dtSeconds;
    if (next <= 0) {
      delete rider.emojiCooldowns[key];
    } else {
      rider.emojiCooldowns[key] = next;
    }
  }
}

export function tryApplyDirectStatusEmoji(
  rider: RiderState,
  emoji: string,
  durationSec?: number,
  cooldownSec?: number,
  allowReplaceRoutine: boolean = true
): boolean {
  if (rider.statusEmoji === emoji) return false;
  if ((rider.emojiCooldowns?.[emoji] ?? 0) > 0) return false;
  if (rider.statusEmoji && !(allowReplaceRoutine && rider.statusEmoji === '🚴')) {
    return false;
  }
  rider.statusEmoji = emoji;
  rider.statusEmojiTimer = durationSec ?? getEmojiDisplayDurationSeconds(emoji, rider.raceMode);
  if (!rider.emojiCooldowns) rider.emojiCooldowns = {};
  rider.emojiCooldowns[emoji] = cooldownSec ?? getEmojiCooldownSeconds(emoji, rider.raceMode);
  return true;
}

/**
 * Applies an AI decision triggerEmoji to a rider once per event/role transition without refreshing
 * active timers or re-triggering steady-state emojis on every simulation tick.
 */
export function applyAiDecisionEmoji(
  rider: RiderState,
  prevRole: TacticalRole | undefined,
  nextRole: TacticalRole,
  triggerEmoji?: string
): boolean {
  if (!triggerEmoji) {
    rider.lastBadgeRole = undefined;
    rider.lastBadgeEmoji = undefined;
    return false;
  }

  if (nextRole !== prevRole) {
    rider.lastBadgeRole = undefined;
    rider.lastBadgeEmoji = undefined;
  }

  // Never re-pop the same emoji while remaining in the exact same steady-state tactical role
  if (
    prevRole === nextRole &&
    rider.lastBadgeRole === nextRole &&
    rider.lastBadgeEmoji === triggerEmoji
  ) {
    return false;
  }

  // Never reset the display timer if this emoji is already visible
  if (rider.statusEmoji === triggerEmoji) {
    return false;
  }

  // Enforce per-emoji cooldown across transitions
  if ((rider.emojiCooldowns?.[triggerEmoji] ?? 0) > 0) {
    return false;
  }

  const isUrgentEvent =
    triggerEmoji === '😠' ||
    triggerEmoji === '😤' ||
    triggerEmoji === '⚡' ||
    triggerEmoji === '💧' ||
    triggerEmoji === '🟢' ||
    triggerEmoji === '🔴' ||
    triggerEmoji === '🟡';

  if (rider.statusEmoji && rider.statusEmoji !== '🚴' && !isUrgentEvent) {
    return false;
  }

  rider.statusEmoji = triggerEmoji;
  rider.statusEmojiTimer = getEmojiDisplayDurationSeconds(triggerEmoji, rider.raceMode);
  if (!rider.emojiCooldowns) rider.emojiCooldowns = {};
  rider.emojiCooldowns[triggerEmoji] = getEmojiCooldownSeconds(triggerEmoji, rider.raceMode);
  rider.lastBadgeRole = nextRole;
  rider.lastBadgeEmoji = triggerEmoji;
  return true;
}
