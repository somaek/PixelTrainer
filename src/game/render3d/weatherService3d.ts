/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type WeatherPresetId =
  | 'clear'
  | 'partly-cloudy'
  | 'overcast'
  | 'misty'
  | 'rain'
  | 'snow';

export interface DaytimeWeatherState {
  preset: WeatherPresetId;
  cloudCoverPct: number; // 0..100
  windSpeedKmh: number; // for gentle cloud drift
  tempC: number | null; // optional for toast display
  wmoCode: number | null;
  isLive: boolean; // true when fetched from Open-Meteo, false on default/override
  label: string; // e.g. "Partly Cloudy"
}

export const WEATHER_PRESET_LABELS: Record<WeatherPresetId, string> = {
  clear: 'Clear',
  'partly-cloudy': 'Partly Cloudy',
  overcast: 'Overcast',
  misty: 'Misty',
  rain: 'Rain',
  snow: 'Snow',
};

export const DEFAULT_DAYTIME_WEATHER: DaytimeWeatherState = {
  preset: 'partly-cloudy',
  cloudCoverPct: 38,
  windSpeedKmh: 12,
  tempC: null,
  wmoCode: null,
  isLive: false,
  label: 'Partly Cloudy',
};

const MANUAL_WEATHER_DEFAULTS: Record<WeatherPresetId, DaytimeWeatherState> = {
  clear: {
    preset: 'clear',
    cloudCoverPct: 5,
    windSpeedKmh: 8,
    tempC: null,
    wmoCode: 0,
    isLive: false,
    label: WEATHER_PRESET_LABELS.clear,
  },
  'partly-cloudy': {
    preset: 'partly-cloudy',
    cloudCoverPct: 38,
    windSpeedKmh: 12,
    tempC: null,
    wmoCode: 2,
    isLive: false,
    label: WEATHER_PRESET_LABELS['partly-cloudy'],
  },
  overcast: {
    preset: 'overcast',
    cloudCoverPct: 88,
    windSpeedKmh: 16,
    tempC: null,
    wmoCode: 3,
    isLive: false,
    label: WEATHER_PRESET_LABELS.overcast,
  },
  misty: {
    preset: 'misty',
    cloudCoverPct: 68,
    windSpeedKmh: 7,
    tempC: null,
    wmoCode: 45,
    isLive: false,
    label: WEATHER_PRESET_LABELS.misty,
  },
  rain: {
    preset: 'rain',
    cloudCoverPct: 95,
    windSpeedKmh: 22,
    tempC: null,
    wmoCode: 61,
    isLive: false,
    label: WEATHER_PRESET_LABELS.rain,
  },
  snow: {
    preset: 'snow',
    cloudCoverPct: 90,
    windSpeedKmh: 15,
    tempC: null,
    wmoCode: 73,
    isLive: false,
    label: WEATHER_PRESET_LABELS.snow,
  },
};

export function getManualWeatherStateReadonly(preset: WeatherPresetId): Readonly<DaytimeWeatherState> {
  return MANUAL_WEATHER_DEFAULTS[preset];
}

export function createManualWeatherState(preset: WeatherPresetId): DaytimeWeatherState {
  return { ...MANUAL_WEATHER_DEFAULTS[preset] };
}

const WEATHER_CACHE_PREFIX = 'cp_weather3d_v2_';
const WEATHER_CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
const WEATHER_FETCH_TIMEOUT_MS = 3500;

const SNOW_WMO_CODES = new Set([71, 73, 75, 77, 85, 86]);
const RAIN_WMO_CODES = new Set([
  51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99,
]);
const MIST_WMO_CODES = new Set([45, 48]);

interface CachedWeatherRecord {
  savedAtMs: number;
  weather: DaytimeWeatherState;
}

export interface OpenMeteoHourlyPayload {
  time?: string[];
  weather_code?: Array<number | null>;
  cloud_cover?: Array<number | null>;
  precipitation?: Array<number | null>;
  wind_speed_10m?: Array<number | null>;
  is_day?: Array<number | null>;
  temperature_2m?: Array<number | null>;
}

export interface OpenMeteoDailyPayload {
  weather_code?: Array<number | null>;
  temperature_2m_max?: Array<number | null>;
}

export interface OpenMeteoForecastResponse {
  hourly?: OpenMeteoHourlyPayload;
  daily?: OpenMeteoDailyPayload;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function getLocalYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildCacheKey(lat: number, lon: number, localYmd: string): string {
  return `${WEATHER_CACHE_PREFIX}${lat.toFixed(1)}_${lon.toFixed(1)}_${localYmd}`;
}

function parseHourFromIso(iso: string | undefined): number {
  if (!iso || iso.length < 13) return -1;
  const h = Number.parseInt(iso.slice(11, 13), 10);
  return Number.isFinite(h) && h >= 0 && h <= 23 ? h : -1;
}

/**
 * Maps WMO weather_code + cloud_cover (%) into one of the 6 daytime 3D weather presets.
 */
export function mapWmoToWeatherPreset(
  wmoCode: number | null,
  cloudCoverPct: number
): WeatherPresetId {
  if (wmoCode !== null && Number.isFinite(wmoCode)) {
    if (SNOW_WMO_CODES.has(wmoCode)) return 'snow';
    if (RAIN_WMO_CODES.has(wmoCode)) return 'rain';
    if (MIST_WMO_CODES.has(wmoCode)) return 'misty';
    if (wmoCode === 3) return 'overcast';
  }
  if (cloudCoverPct >= 80) return 'overcast';
  if ((wmoCode === 0 || wmoCode === 1) && cloudCoverPct <= 30) return 'clear';
  if (wmoCode === null && cloudCoverPct < 22) return 'clear';
  return 'partly-cloudy';
}

/**
 * Selects a daytime hourly index from Open-Meteo's forecast payload:
 * - Strictly filters to `is_day === 1`, preferring the 12:00–15:00 afternoon race window
 *   (targeting 13:00 / 14:00 first).
 * - If polar winter has zero `is_day === 1` hours, falls back to 13:00 local time.
 */
export function selectDaytimeHourlyIndex(hourly?: OpenMeteoHourlyPayload): number {
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    return -1;
  }

  const len = hourly.time.length;
  const isDayArr = Array.isArray(hourly.is_day) ? hourly.is_day : null;
  const daytimeIndices: number[] = [];

  for (let i = 0; i < len; i++) {
    if (isDayArr && isDayArr[i] === 1) {
      daytimeIndices.push(i);
    }
  }

  // Prefer afternoon race window 12:00–15:00 local time (targeting 13:00 / 14:00 first)
  if (daytimeIndices.length > 0) {
    let bestIdx = daytimeIndices[0];
    let bestScore = Infinity;

    for (let i = 0; i < daytimeIndices.length; i++) {
      const idx = daytimeIndices[i];
      const hour = parseHourFromIso(hourly.time[idx]);
      if (hour < 0) continue;
      const inAfternoonWindow = hour >= 12 && hour <= 15;
      // Target 13:00 (dist 0.3) & 14:00 (dist 0.7), then 12:00 (1.3) & 15:00 (1.7)
      const distFromTarget = Math.abs(hour - 13.3);
      const score = (inAfternoonWindow ? 0 : 100) + distFromTarget;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  // Polar winter fallback (no is_day === 1): pick 13:00 local time (or closest)
  let fallbackIdx = Math.min(13, len - 1);
  let bestDist = Infinity;
  for (let i = 0; i < len; i++) {
    const hour = parseHourFromIso(hourly.time[i]);
    if (hour < 0) continue;
    const dist = Math.abs(hour - 13);
    if (dist < bestDist) {
      bestDist = dist;
      fallbackIdx = i;
    }
  }
  return fallbackIdx;
}

/**
 * Parses an Open-Meteo response into a clean daytime weather state.
 */
export function parseOpenMeteoDaytimeWeather(
  payload: OpenMeteoForecastResponse | null | undefined
): DaytimeWeatherState | null {
  if (!payload || typeof payload !== 'object') return null;

  const hourly = payload.hourly;
  const daily = payload.daily;
  const idx = selectDaytimeHourlyIndex(hourly);

  const rawWmo =
    idx >= 0 && typeof hourly?.weather_code?.[idx] === 'number'
      ? hourly.weather_code[idx]!
      : typeof daily?.weather_code?.[0] === 'number'
      ? daily.weather_code[0]!
      : null;

  const rawCloud =
    idx >= 0 && typeof hourly?.cloud_cover?.[idx] === 'number'
      ? hourly.cloud_cover[idx]!
      : null;

  const rawWind =
    idx >= 0 && typeof hourly?.wind_speed_10m?.[idx] === 'number'
      ? hourly.wind_speed_10m[idx]!
      : null;

  const rawTemp =
    idx >= 0 && typeof hourly?.temperature_2m?.[idx] === 'number'
      ? hourly.temperature_2m[idx]!
      : typeof daily?.temperature_2m_max?.[0] === 'number'
      ? daily.temperature_2m_max[0]!
      : null;

  if (rawWmo === null && rawCloud === null) {
    return null;
  }

  const cloudCoverPct = clamp(
    rawCloud !== null && Number.isFinite(rawCloud)
      ? Math.round(rawCloud)
      : rawWmo === 0
      ? 5
      : rawWmo === 1
      ? 15
      : rawWmo === 3
      ? 88
      : 42,
    0,
    100
  );

  const preset = mapWmoToWeatherPreset(rawWmo, cloudCoverPct);
  const windSpeedKmh = clamp(
    rawWind !== null && Number.isFinite(rawWind) ? Math.round(rawWind * 10) / 10 : 12,
    0,
    80
  );
  const tempC =
    rawTemp !== null && Number.isFinite(rawTemp) ? Math.round(rawTemp) : null;

  return {
    preset,
    cloudCoverPct,
    windSpeedKmh,
    tempC,
    wmoCode: rawWmo,
    isLive: true,
    label: WEATHER_PRESET_LABELS[preset],
  };
}

function readCachedWeather(cacheKey: string): DaytimeWeatherState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedWeatherRecord>;
    if (
      typeof parsed.savedAtMs !== 'number' ||
      Date.now() - parsed.savedAtMs > WEATHER_CACHE_TTL_MS ||
      !parsed.weather ||
      typeof parsed.weather.preset !== 'string' ||
      !(parsed.weather.preset in WEATHER_PRESET_LABELS)
    ) {
      return null;
    }
    return parsed.weather as DaytimeWeatherState;
  } catch {
    return null;
  }
}

function writeCachedWeather(cacheKey: string, weather: DaytimeWeatherState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const record: CachedWeatherRecord = {
      savedAtMs: Date.now(),
      weather,
    };
    localStorage.setItem(cacheKey, JSON.stringify(record));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * Fetches today's daytime weather at (lat, lon) from Open-Meteo (zero API key, 3500ms timeout,
 * 3-hour localStorage cache). Silently returns DEFAULT_DAYTIME_WEATHER on any error or timeout.
 */
export async function fetchTodayDaytimeWeather(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<DaytimeWeatherState> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || typeof fetch !== 'function') {
    return DEFAULT_DAYTIME_WEATHER;
  }
  if (signal?.aborted) {
    return DEFAULT_DAYTIME_WEATHER;
  }

  const cacheKey = buildCacheKey(lat, lon, getLocalYmd());
  const cached = readCachedWeather(cacheKey);
  if (cached) {
    return cached;
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const timer =
    typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), WEATHER_FETCH_TIMEOUT_MS)
      : null;

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}` +
      `&longitude=${lon.toFixed(3)}` +
      `&hourly=weather_code,cloud_cover,precipitation,wind_speed_10m,is_day,temperature_2m` +
      `&daily=weather_code,temperature_2m_max&forecast_days=1&timezone=auto`;

    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      signal: controller.signal,
    });
    if (!res.ok) {
      return DEFAULT_DAYTIME_WEATHER;
    }

    const json = (await res.json()) as OpenMeteoForecastResponse;
    const parsed = parseOpenMeteoDaytimeWeather(json);
    if (!parsed) {
      return DEFAULT_DAYTIME_WEATHER;
    }

    writeCachedWeather(cacheKey, parsed);
    return parsed;
  } catch {
    return DEFAULT_DAYTIME_WEATHER;
  } finally {
    if (timer !== null && typeof clearTimeout === 'function') {
      clearTimeout(timer);
    }
    signal?.removeEventListener('abort', onParentAbort);
  }
}
