/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const SURNAME_PREFIX_PATTERNS = [
  " van 't ",
  ' van der ',
  ' van den ',
  ' van de ',
  ' van ',
  ' de la ',
  ' de los ',
  ' del ',
  ' de ',
  ' der ',
  ' den ',
  ' von ',
  ' du ',
  ' da ',
  ' di ',
  ' la ',
  ' le ',
] as const;

const RIDER_LAST_NAME_CACHE = new Map<string, string>();
const MAX_RIDER_LAST_NAME_CACHE = 2048;

/**
 * Extracts a cyclist's last name from their full name, respecting multi-word surnames (e.g. "van Aert", "van der Poel", "Van Wilder", "de Jong", "Paret-Peintre").
 */
export function getRiderLastName(fullName: string): string {
  if (!fullName) return '';
  const cached = RIDER_LAST_NAME_CACHE.get(fullName);
  if (cached !== undefined) return cached;

  const trimmed = fullName.trim();
  const parts = trimmed.split(/\s+/);
  let result: string;
  if (parts.length <= 1) {
    result = trimmed;
  } else {
    const lower = trimmed.toLowerCase();
    result = parts[parts.length - 1];
    for (let i = 0; i < SURNAME_PREFIX_PATTERNS.length; i++) {
      const matchIdx = lower.lastIndexOf(SURNAME_PREFIX_PATTERNS[i]);
      if (matchIdx !== -1) {
        result = trimmed.substring(matchIdx + 1);
        break;
      }
    }
  }

  if (RIDER_LAST_NAME_CACHE.size >= MAX_RIDER_LAST_NAME_CACHE) {
    RIDER_LAST_NAME_CACHE.clear();
  }
  RIDER_LAST_NAME_CACHE.set(fullName, result);
  return result;
}
