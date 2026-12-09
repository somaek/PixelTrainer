/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { StageRaceTeamRole } from './types.ts';

export interface UciBibAssignable {
  id: string;
  name: string;
  bib: number;
  isPlayer?: boolean;
  isUserTeam?: boolean;
  team?: string;
  nationality?: string;
  teamRole?: StageRaceTeamRole;
  raceMode?: string;
  rating?: number;
  criticalPower?: number;
}

const ROLE_PRIORITY: Record<string, number> = {
  leader: 0,
  'secondary-leader': 1,
  'third-leader': 2,
  domestique: 3,
};

/**
 * Known pro cycling team names mapped to crisp uppercase back-of-jersey sponsor prints
 * (max ~10 chars so shoulders remain bold and readable from drafting distance in 3D).
 */
const TEAM_SHORT_NAME_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/uae\s+team\s+emirates|uae\s+adq/i, 'UAE'],
  [/visma|lease\s+a\s+bike/i, 'VISMA'],
  [/alpecin/i, 'ALPECIN'],
  [/lidl[\s-]+trek/i, 'LIDL-TREK'],
  [/soudal|quick[\s-]*step/i, 'SOUDAL'],
  [/ineos/i, 'INEOS'],
  [/red\s+bull|bora/i, 'RED BULL'],
  [/ef\s+education|ef[\s-]+oatly/i, 'EF'],
  [/decathlon|ag2r|cma\s+cgm/i, 'DECATHLON'],
  [/bahrain/i, 'BAHRAIN'],
  [/groupama|fdj/i, 'FDJ'],
  [/movistar/i, 'MOVISTAR'],
  [/jayco|alula|liv\s+alula/i, 'JAYCO'],
  [/picnic|postnl|dsm/i, 'PICNIC'],
  [/astana/i, 'ASTANA'],
  [/cofidis/i, 'COFIDIS'],
  [/intermarch[eé]|wanty/i, 'WANTY'],
  [/ark[eé]a/i, 'ARKEA'],
  [/israel[\s-]+premier/i, 'ISRAEL'],
  [/lotto/i, 'LOTTO'],
  [/uno[\s-]*x/i, 'UNO-X'],
  [/tudor/i, 'TUDOR'],
  [/q36\.5|pinarello/i, 'Q36.5'],
  [/totalenergies|total\s+energies/i, 'TOTAL'],
  [/flanders[\s-]+baloise/i, 'FLANDERS'],
  [/nsn\s+cycling/i, 'NSN'],
  [/sd\s+worx/i, 'SD WORX'],
  [/canyon[\s//-]+sram/i, 'CANYON'],
  [/fenix/i, 'FENIX'],
  [/ceratizit/i, 'CERATIZIT'],
  [/human\s+powered/i, 'HPH'],
  [/roland/i, 'ROLAND'],
  [/uno[\s-]*x/i, 'UNO-X'],
  [/st\s+michel/i, 'ST MICHEL'],
  [/volkerwessels/i, 'VOLKER'],
  [/cofidis/i, 'COFIDIS'],
  [/burgos/i, 'BURGOS'],
  [/caja\s+rural/i, 'CAJA RURAL'],
  [/euskaltel/i, 'EUSKALTEL'],
  [/kern\s+pharma/i, 'KERN'],
  [/polti|kometa/i, 'POLTI'],
  [/bardiani|vf\s+group/i, 'BARDIANI'],
  [/corratec|toscana/i, 'CORRATEC'],
  [/novo\s+nordisk/i, 'NOVO'],
  [/wagner\s+bazin/i, 'WAGNER'],
  [/unibet|tietema/i, 'UNIBET'],
];

const COUNTRY_NAME_BY_CODE: Readonly<Record<string, string>> = {
  AUS: 'AUSTRALIA',
  AUT: 'AUSTRIA',
  BEL: 'BELGIUM',
  CAN: 'CANADA',
  COL: 'COLOMBIA',
  CZE: 'CZECHIA',
  DEN: 'DENMARK',
  ECU: 'ECUADOR',
  ERI: 'ERITREA',
  ESP: 'SPAIN',
  FRA: 'FRANCE',
  GBR: 'BRITAIN',
  GER: 'GERMANY',
  IRL: 'IRELAND',
  ITA: 'ITALY',
  KAZ: 'KAZAKHSTAN',
  LAT: 'LATVIA',
  LUX: 'LUXEMBOURG',
  MEX: 'MEXICO',
  NED: 'NEDERLAND',
  NOR: 'NORWAY',
  NZL: 'N ZEALAND',
  POL: 'POLAND',
  POR: 'PORTUGAL',
  RSA: 'S AFRICA',
  SLO: 'SLOVENIA',
  SUI: 'SUISSE',
  SVK: 'SLOVAKIA',
  SWE: 'SWEDEN',
  USA: 'USA',
};

const COMPOUND_SURNAME_PARTICLES = new Set([
  'van',
  'von',
  'de',
  'del',
  'della',
  'da',
  'di',
  'du',
  'la',
  'le',
  'ten',
  'ter',
  'der',
]);

/**
 * Extracts a crisp uppercase surname suitable for printing across the mid-back of a 3D jersey.
 * Preserves European compound prefixes (e.g. "VAN DER POEL", "VAN AERT", "DE LIE").
 */
export function extractJerseySurname(fullName: string): string {
  const trimmed = (fullName || '').trim();
  if (!trimmed) return 'RIDER';
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) {
    return parts[0].toUpperCase().slice(0, 12);
  }

  let startIdx = parts.length - 1;
  while (startIdx > 0 && COMPOUND_SURNAME_PARTICLES.has(parts[startIdx - 1].toLowerCase())) {
    startIdx--;
  }

  const combined = parts.slice(startIdx).join(' ').toUpperCase();
  if (combined.length <= 12) {
    return combined;
  }
  // If compound surname exceeds 12 chars (e.g. "VAN DER POEL" is 12, "VAN DEN BROEK" is 13),
  // condense inner particles cleanly or keep final surname legible.
  const compact = combined.replace(/\s+/g, ' ');
  if (compact.length <= 13) {
    return compact;
  }
  return parts[parts.length - 1].toUpperCase().slice(0, 12);
}

/**
 * Formats a concise, high-impact uppercase team or nation sponsor label for 3D jersey shoulders.
 */
export function formatTeamJerseyShortName(
  teamName?: string,
  nationality?: string,
  raceMode?: string
): string {
  if (raceMode === 'world-championships') {
    const code = (nationality || '').trim().toUpperCase();
    if (code) {
      return COUNTRY_NAME_BY_CODE[code] ?? code.slice(0, 9);
    }
  }

  const raw = (teamName || '').trim();
  if (!raw) {
    const code = (nationality || '').trim().toUpperCase();
    return code ? COUNTRY_NAME_BY_CODE[code] ?? code.slice(0, 9) : 'PRO TEAM';
  }

  for (let i = 0; i < TEAM_SHORT_NAME_RULES.length; i++) {
    const [pattern, shortLabel] = TEAM_SHORT_NAME_RULES[i];
    if (pattern.test(raw)) {
      return shortLabel;
    }
  }

  // Fallback: strip generic prefixes/suffixes and keep the punchy primary sponsor word(s)
  const cleaned = raw
    .replace(/^team\s+/i, '')
    .replace(/\b(pro\s+cycling|cycling\s+team|cycling|team)\b/gi, '')
    .replace(/[|•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = (cleaned || raw).split(/[\s-]+/).filter(Boolean);
  if (words.length === 0) return 'PRO TEAM';

  let label = words[0].toUpperCase();
  if (words.length > 1 && label.length <= 3 && (label.length + 1 + words[1].length) <= 10) {
    label = `${label} ${words[1].toUpperCase()}`;
  }
  return label.slice(0, 10);
}

/**
 * Resolves the grouping key used for UCI team-prefix bib allocation.
 * In World Championships riders race in national squads; otherwise they group by pro team.
 */
export function resolveUciTeamGroupKey(rider: Pick<UciBibAssignable, 'team' | 'nationality' | 'raceMode' | 'id'>): string {
  if (rider.raceMode === 'world-championships') {
    const nat = (rider.nationality || '').trim().toUpperCase();
    if (nat) return `NAT:${nat}`;
  }
  const team = (rider.team || '').trim();
  if (team) return `TEAM:${team.toLowerCase()}`;
  const nat = (rider.nationality || '').trim().toUpperCase();
  if (nat) return `NAT:${nat}`;
  return `IND:${rider.id}`;
}

/**
 * Assigns authentic UCI WorldTour team-prefix race bib numbers to every rider in a peloton:
 * - First digit(s) identify the team (1, 2, 3, ..., 10, 11, ...), with the player's squad as Team 1 (`11–19`).
 * - Final digit (`1`–`9`, never `0`) identifies the rider within the team (`X1` = leader, `X2–X9` = teammates).
 * - Teams with >9 riders cleanly spill into consecutive 10-blocks (`11–19`, `21–29`) so every rider has a unique bib.
 * Mutates `rider.bib` in place and returns the peloton for chaining.
 */
export function assignUciBibNumbers<T extends UciBibAssignable>(riders: T[]): T[] {
  if (riders.length === 0) return riders;

  interface TeamBucket {
    key: string;
    hasPlayer: boolean;
    isUserTeam: boolean;
    topScore: number;
    members: T[];
  }

  const bucketMap = new Map<string, TeamBucket>();

  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    const key = resolveUciTeamGroupKey(r);
    const score = (r.rating ?? 0) * 10 + (r.criticalPower ?? 0) * 0.1;
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        key,
        hasPlayer: Boolean(r.isPlayer),
        isUserTeam: Boolean(r.isUserTeam),
        topScore: score,
        members: [r],
      };
      bucketMap.set(key, bucket);
    } else {
      bucket.members.push(r);
      if (r.isPlayer) bucket.hasPlayer = true;
      if (r.isUserTeam) bucket.isUserTeam = true;
      if (score > bucket.topScore) bucket.topScore = score;
    }
  }

  // Deterministic team order: Player's squad -> other user team -> top team strength -> key alpha
  const buckets = Array.from(bucketMap.values()).sort((a, b) => {
    if (a.hasPlayer !== b.hasPlayer) return a.hasPlayer ? -1 : 1;
    if (a.isUserTeam !== b.isUserTeam) return a.isUserTeam ? -1 : 1;
    if (Math.abs(b.topScore - a.topScore) > 0.001) return b.topScore - a.topScore;
    return a.key.localeCompare(b.key);
  });

  let nextTeamPrefix = 1;

  for (let bIdx = 0; bIdx < buckets.length; bIdx++) {
    const members = [...buckets[bIdx].members].sort((a, b) => {
      const hasExplicitRoles = a.teamRole !== undefined || b.teamRole !== undefined;
      if (hasExplicitRoles) {
        const ra = ROLE_PRIORITY[a.teamRole || 'domestique'] ?? 3;
        const rb = ROLE_PRIORITY[b.teamRole || 'domestique'] ?? 3;
        if (ra !== rb) return ra - rb;
      } else if (Boolean(a.isPlayer) !== Boolean(b.isPlayer)) {
        // In solo/classic modes without explicit team roles, player wears X1 for their team
        return a.isPlayer ? -1 : 1;
      }

      const ratingDiff = (b.rating ?? 0) - (a.rating ?? 0);
      if (Math.abs(ratingDiff) > 0.001) return ratingDiff;

      const cpDiff = (b.criticalPower ?? 0) - (a.criticalPower ?? 0);
      if (Math.abs(cpDiff) > 0.001) return cpDiff;

      if (Boolean(a.isPlayer) !== Boolean(b.isPlayer)) {
        return a.isPlayer ? -1 : 1;
      }

      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });

    // Assign slots 1..9 per 10-block (authentic UCI WorldTour: never ends in 0)
    for (let offset = 0; offset < members.length; offset += 9) {
      const prefix = nextTeamPrefix++;
      const blockEnd = Math.min(members.length, offset + 9);
      for (let m = offset; m < blockEnd; m++) {
        const riderDigit = (m - offset) + 1;
        members[m].bib = prefix * 10 + riderDigit;
      }
    }
  }

  return riders;
}

/**
 * Checks whether a roster already uses valid UCI team-prefix bibs (all >= 11, none ending in 0, unique).
 */
export function hasValidUciBibNumbers(riders: readonly Pick<UciBibAssignable, 'bib'>[]): boolean {
  if (riders.length === 0) return true;
  const seen = new Set<number>();
  for (let i = 0; i < riders.length; i++) {
    const bib = riders[i].bib;
    if (!Number.isInteger(bib) || bib < 11 || bib % 10 === 0 || seen.has(bib)) {
      return false;
    }
    seen.add(bib);
  }
  return true;
}
