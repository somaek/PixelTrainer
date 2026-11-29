/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { StageRaceDefinition } from './types.ts';

export interface TourBadgeOption {
  emoji: string;
  code: string;
  label: string;
}

export const DEFAULT_TOUR_BADGE = '🏆';

export const TOUR_BADGE_OPTIONS: TourBadgeOption[] = [
  { emoji: '🏆', code: 'TOUR', label: 'Trophy (Default)' },
  { emoji: '🌍', code: 'WLD', label: 'World / International' },
  { emoji: '🇫🇷', code: 'FRA', label: 'France' },
  { emoji: '🇮🇹', code: 'ITA', label: 'Italy' },
  { emoji: '🇪🇸', code: 'ESP', label: 'Spain' },
  { emoji: '🇧🇪', code: 'BEL', label: 'Belgium' },
  { emoji: '🇳🇱', code: 'NED', label: 'Netherlands' },
  { emoji: '🇦🇺', code: 'AUS', label: 'Australia' },
  { emoji: '🇺🇸', code: 'USA', label: 'United States' },
  { emoji: '🇬🇧', code: 'GBR', label: 'United Kingdom' },
  { emoji: '🇨🇭', code: 'SUI', label: 'Switzerland' },
  { emoji: '🇩🇪', code: 'GER', label: 'Germany' },
  { emoji: '🇩🇰', code: 'DEN', label: 'Denmark' },
  { emoji: '🇳🇴', code: 'NOR', label: 'Norway' },
  { emoji: '🇸🇮', code: 'SLO', label: 'Slovenia' },
  { emoji: '🇨🇴', code: 'COL', label: 'Colombia' },
  { emoji: '🇨🇦', code: 'CAN', label: 'Canada' },
  { emoji: '🇵🇹', code: 'POR', label: 'Portugal' },
  { emoji: '🇦🇹', code: 'AUT', label: 'Austria' },
  { emoji: '🇵🇱', code: 'POL', label: 'Poland' },
  { emoji: '🇨🇿', code: 'CZE', label: 'Czechia' },
  { emoji: '🇮🇪', code: 'IRL', label: 'Ireland' },
  { emoji: '🇱🇺', code: 'LUX', label: 'Luxembourg' },
  { emoji: '🇯🇵', code: 'JPN', label: 'Japan' },
  { emoji: '🇰🇷', code: 'KOR', label: 'South Korea' },
  { emoji: '🇨🇳', code: 'CHN', label: 'China' },
  { emoji: '🇭🇷', code: 'CRO', label: 'Croatia' },
  { emoji: '🇳🇿', code: 'NZL', label: 'New Zealand' },
  { emoji: '🇿🇦', code: 'RSA', label: 'South Africa' },
  { emoji: '🇦🇪', code: 'UAE', label: 'United Arab Emirates' },
  { emoji: '🇴🇲', code: 'OMA', label: 'Oman' },
  { emoji: '🇸🇦', code: 'KSA', label: 'Saudi Arabia' },
  { emoji: '🇸🇪', code: 'SWE', label: 'Sweden' },
  { emoji: '🇭🇺', code: 'HUN', label: 'Hungary' },
  { emoji: '🇸🇰', code: 'SVK', label: 'Slovakia' },
  { emoji: '🇹🇷', code: 'TUR', label: 'Turkey' },
  { emoji: '🇲🇽', code: 'MEX', label: 'Mexico' },
  { emoji: '🇦🇷', code: 'ARG', label: 'Argentina' },
  { emoji: '🇧🇷', code: 'BRA', label: 'Brazil' },
  { emoji: '🇪🇨', code: 'ECU', label: 'Ecuador' },
  { emoji: '🇬🇷', code: 'GRE', label: 'Greece' },
  { emoji: '🇷🇴', code: 'ROU', label: 'Romania' },
];

/**
 * Resolves the display badge emoji (country flag or trophy) for a Stage Race.
 * Explicitly chosen `tour.badgeEmoji` always takes precedence; otherwise falls
 * back to lightweight name/description inference, then the default trophy.
 */
export function getTourBadgeEmoji(
  tour: Pick<StageRaceDefinition, 'id' | 'name' | 'description' | 'badgeEmoji'> | null | undefined
): string {
  if (!tour) return DEFAULT_TOUR_BADGE;
  if (typeof tour.badgeEmoji === 'string' && tour.badgeEmoji.trim().length > 0) {
    return tour.badgeEmoji.trim();
  }
  const hay = `${tour.id || ''} ${tour.name || ''} ${tour.description || ''}`.toLowerCase();
  if (/france|tdff|ventoux|roubaix|paris|tro[\s-]*bro|dauphin[eé]|alsace|bretagne/i.test(hay)) return '🇫🇷';
  if (/italia|giro|strade|sanremo|stelvio|tuscany|tirreno|lombardia|trentino/i.test(hay)) return '🇮🇹';
  if (/espa[ñn]a|vuelta|mallorca|calobra|catalunya|itzulia|basque|andaluc|burgos/i.test(hay)) return '🇪🇸';
  if (/flanders|vlaanderen|ardennes|huy|belgium|li[eè]ge|wallonie/i.test(hay)) return '🇧🇪';
  if (/netherlands|holland|amstel|limburg|simac/i.test(hay)) return '🇳🇱';
  if (/australia|down[\s-]*under|adelaide|willunga|tanunda|surf[\s-]*coast|cadel/i.test(hay)) return '🇦🇺';
  if (/suisse|swiss|romandie|switzerland/i.test(hay)) return '🇨🇭';
  if (/britain|yorkshire|wales|scotland|uk\b/i.test(hay)) return '🇬🇧';
  if (/california|utah|colorado|maryland|usa\b|united states/i.test(hay)) return '🇺🇸';
  if (/deutschland|germany|hamburg|eschborn/i.test(hay)) return '🇩🇪';
  if (/danmark|denmark/i.test(hay)) return '🇩🇰';
  if (/norway|arctic/i.test(hay)) return '🇳🇴';
  if (/slovenia|slovenija/i.test(hay)) return '🇸🇮';
  if (/colombia/i.test(hay)) return '🇨🇴';
  if (/canada|qu[eé]bec|montr[eé]al/i.test(hay)) return '🇨🇦';
  if (/portugal|algarve/i.test(hay)) return '🇵🇹';
  if (/austria|[öo]sterreich/i.test(hay)) return '🇦🇹';
  if (/poland|pologne/i.test(hay)) return '🇵🇱';
  if (/gyeongnam|korea/i.test(hay)) return '🇰🇷';
  if (/kyushu|japan/i.test(hay)) return '🇯🇵';
  if (/cro[\s-]*race|croatia/i.test(hay)) return '🇭🇷';
  if (/poyang|china|jiangxi|guangxi/i.test(hay)) return '🇨🇳';
  if (/uae|dubai|abu[\s-]*dhabi/i.test(hay)) return '🇦🇪';
  if (/oman/i.test(hay)) return '🇴🇲';
  if (/new[\s-]*zealand/i.test(hay)) return '🇳🇿';
  if (/turkey|t[üu]rkiye/i.test(hay)) return '🇹🇷';
  return DEFAULT_TOUR_BADGE;
}
