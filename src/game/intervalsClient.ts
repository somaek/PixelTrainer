/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IntervalsPowerEstimateResult } from './intervalsParser.ts';
import type { IntervalsCurveWindow } from './types.ts';

export interface IntervalsAthlete {
  id: string;
  name: string;
}

export interface IntervalsStatus {
  available: boolean;
  configured: boolean;
  connected: boolean;
  athlete: IntervalsAthlete | null;
  scope?: string | null;
  callbackUrl: string | null;
  offlineReason?: string;
}

export interface IntervalsEstimatesResponse extends IntervalsPowerEstimateResult {
  athlete: IntervalsAthlete;
}

export interface IntervalsCalendarWorkoutEvent {
  id: string;
  name: string;
  start_date_local: string;
  description: string;
  moving_time: number | null;
  icu_training_load: number | null;
  workout_doc: Record<string, unknown> | null;
  type: string;
}

export interface IntervalsLibraryWorkoutItem {
  id: string;
  name: string;
  description: string;
  moving_time: number | null;
  icu_training_load: number | null;
  workout_doc: Record<string, unknown> | null;
  type: string;
  folder_id: string | null;
  folder_name?: string;
}

export interface IntervalsLibraryFolder {
  id: string;
  name: string;
  type: string;
  shared: boolean;
  workouts: IntervalsLibraryWorkoutItem[];
}

export type IntervalsWorkoutFetchResult<T> =
  | { ok: true; data: T }
  | { ok: false; needsReauth: true; requiredScopes: string[]; error: string }
  | { ok: false; needsReauth: false; status: number; error: string };

export interface IntervalsUploadResponse {
  ok: true;
  activityId: string | null;
  activityUrl: string;
  name: string;
}

// Keep opaque server session handle strictly in memory (never in localStorage/sessionStorage)
let inMemorySessionToken: string | null = null;

function isOfflineDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return true;
  return window.location.protocol === 'file:';
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ChassePatate',
    ...(extra || {}),
  };
  if (inMemorySessionToken) {
    headers.Authorization = `Bearer ${inMemorySessionToken}`;
  }
  return headers;
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return null;
  }
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function fetchIntervalsStatus(): Promise<IntervalsStatus> {
  if (isOfflineDesktopRuntime()) {
    return {
      available: false,
      configured: false,
      connected: false,
      athlete: null,
      callbackUrl: null,
      offlineReason:
        'Intervals.icu OAuth requires the Chasse Patate web server. Manual power settings and your 5 local FIT backups remain available offline.',
    };
  }

  try {
    const res = await fetch('/api/intervals/status', {
      method: 'GET',
      credentials: 'include',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok || !data) {
      return {
        available: false,
        configured: false,
        connected: false,
        athlete: null,
        callbackUrl: null,
        offlineReason: 'Intervals.icu sync server is currently unavailable.',
      };
    }

    const connected = Boolean(data.connected);
    if (!connected) {
      inMemorySessionToken = null;
    }

    const athleteObj =
      data.athlete && typeof data.athlete === 'object'
        ? (data.athlete as { id?: unknown; name?: unknown })
        : null;

    return {
      available: true,
      configured: Boolean(data.configured),
      connected,
      athlete:
        connected && athleteObj?.id
          ? {
              id: String(athleteObj.id),
              name: String(athleteObj.name || athleteObj.id),
            }
          : null,
      scope: typeof data.scope === 'string' ? data.scope : null,
      callbackUrl: typeof data.callbackUrl === 'string' ? data.callbackUrl : null,
    };
  } catch {
    return {
      available: false,
      configured: false,
      connected: false,
      athlete: null,
      callbackUrl: null,
      offlineReason: 'Could not reach the Chasse Patate sync server.',
    };
  }
}

/**
 * Initiates the Intervals.icu OAuth 2.0 sign-in popup directly to intervals.icu/oauth/authorize.
 * Never calls window.alert(); resolves with athlete info or rejects with a user-readable error.
 */
export async function connectIntervalsOAuth(): Promise<IntervalsAthlete> {
  if (isOfflineDesktopRuntime()) {
    throw new Error('Intervals.icu OAuth is only available when running via the web server.');
  }

  const urlRes = await fetch('/api/intervals/auth/url', {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });

  const urlData = await parseJsonSafe(urlRes);
  if (!urlRes.ok || !urlData || typeof urlData.url !== 'string') {
    const msg =
      (urlData && typeof urlData.error === 'string' && urlData.error) ||
      'Intervals.icu OAuth is not configured on this server.';
    throw new Error(msg);
  }

  const width = 560;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  const popup = window.open(
    urlData.url,
    'intervals_icu_oauth',
    `width=${width},height=${height},left=${left},top=${top},noopener=no,noreferrer=no`
  );

  if (!popup) {
    throw new Error(
      'Sign-in popup was blocked by your browser. Please allow popups for this site and click Connect again.'
    );
  }

  return await new Promise<IntervalsAthlete>((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error('Intervals.icu sign-in timed out. Please try connecting again.'));
    }, 5 * 60 * 1000);

    const pollClosedId = window.setInterval(() => {
      try {
        if (popup.closed && !settled) {
          cleanup();
          // Give any in-flight cookie a moment by checking status before declaring cancel
          fetchIntervalsStatus()
            .then((status) => {
              if (status.connected && status.athlete) {
                resolve(status.athlete);
              } else {
                reject(new Error('Intervals.icu sign-in window was closed before completing.'));
              }
            })
            .catch(() => {
              reject(new Error('Intervals.icu sign-in window was closed before completing.'));
            });
        }
      } catch {
        // Ignore cross-origin window inspection errors
      }
    }, 600);

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as
        | {
            type?: string;
            sessionToken?: string;
            athlete?: IntervalsAthlete;
            error?: string;
          }
        | undefined;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'INTERVALS_OAUTH_SUCCESS' && payload.athlete?.id) {
        if (typeof payload.sessionToken === 'string' && payload.sessionToken) {
          inMemorySessionToken = payload.sessionToken;
        }
        cleanup();
        resolve({
          id: String(payload.athlete.id),
          name: String(payload.athlete.name || payload.athlete.id),
        });
      } else if (payload.type === 'INTERVALS_OAUTH_ERROR') {
        cleanup();
        reject(new Error(payload.error || 'Intervals.icu sign-in failed.'));
      }
    };

    const cleanup = () => {
      settled = true;
      window.clearTimeout(timeoutId);
      window.clearInterval(pollClosedId);
      window.removeEventListener('message', handleMessage);
    };

    window.addEventListener('message', handleMessage);
  });
}

export async function disconnectIntervals(): Promise<void> {
  inMemorySessionToken = null;
  if (isOfflineDesktopRuntime()) return;
  try {
    await fetch('/api/intervals/disconnect', {
      method: 'POST',
      credentials: 'include',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
    });
  } catch {
    // Local disconnect still succeeds
  }
}

export async function fetchIntervalsEstimates(
  windowRange: IntervalsCurveWindow
): Promise<IntervalsEstimatesResponse> {
  const res = await fetch(
    `/api/intervals/estimates?window=${encodeURIComponent(windowRange)}`,
    {
      method: 'GET',
      credentials: 'include',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
    }
  );

  const data = await parseJsonSafe(res);
  if (!res.ok || !data) {
    if (res.status === 401) {
      inMemorySessionToken = null;
    }
    const msg =
      (data && typeof data.error === 'string' && data.error) ||
      `Could not load Intervals.icu power estimates (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  return data as unknown as IntervalsEstimatesResponse;
}

export async function uploadFitToIntervals(params: {
  bytes: Uint8Array;
  filename: string;
  name: string;
  description: string;
  externalId: string;
}): Promise<IntervalsUploadResponse> {
  const query = new URLSearchParams({
    filename: params.filename,
    name: params.name,
    description: params.description,
    externalId: params.externalId,
  });

  const payloadCopy = new Uint8Array(params.bytes.byteLength);
  payloadCopy.set(params.bytes);

  const res = await fetch(`/api/intervals/upload?${query.toString()}`, {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders({
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    }),
    body: payloadCopy.buffer,
  });

  const data = await parseJsonSafe(res);
  if (!res.ok || !data) {
    if (res.status === 401) {
      inMemorySessionToken = null;
    }
    const msg =
      (data && typeof data.error === 'string' && data.error) ||
      `Intervals.icu upload failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  return {
    ok: true,
    activityId: typeof data.activityId === 'string' ? data.activityId : null,
    activityUrl:
      typeof data.activityUrl === 'string' && data.activityUrl.startsWith('https://intervals.icu/')
        ? data.activityUrl
        : 'https://intervals.icu/',
    name: typeof data.name === 'string' ? data.name : params.name,
  };
}

function handleWorkoutFetchError<T>(
  res: Response,
  data: Record<string, unknown> | null,
  fallbackLabel: string
): IntervalsWorkoutFetchResult<T> {
  if (res.status === 403 && data?.needsReauth === true) {
    // Intentionally keep inMemorySessionToken alive so existing FIT uploads continue working.
    const requiredScopes = Array.isArray(data.requiredScopes)
      ? data.requiredScopes.map((s) => String(s))
      : ['ACTIVITY:WRITE', 'SETTINGS:READ', 'CALENDAR:READ', 'LIBRARY:READ'];
    return {
      ok: false,
      needsReauth: true,
      requiredScopes,
      error:
        typeof data.error === 'string'
          ? data.error
          : 'Reconnect Intervals.icu to grant Calendar and Library workout read access.',
    };
  }
  return {
    ok: false,
    needsReauth: false,
    status: res.status,
    error:
      (data && typeof data.error === 'string' && data.error) ||
      `${fallbackLabel} (HTTP ${res.status}).`,
  };
}

export async function fetchIntervalsCalendarWorkouts(opts?: {
  oldest?: string;
  newest?: string;
}): Promise<IntervalsWorkoutFetchResult<IntervalsCalendarWorkoutEvent[]>> {
  if (isOfflineDesktopRuntime()) {
    return {
      ok: false,
      needsReauth: false,
      status: 0,
      error: 'Intervals.icu workout sync requires the web server.',
    };
  }
  const query = new URLSearchParams();
  if (opts?.oldest) query.set('oldest', opts.oldest);
  if (opts?.newest) query.set('newest', opts.newest);
  const qs = query.toString();
  const res = await fetch(`/api/intervals/workouts/calendar${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok || !data || data.ok === false) {
    return handleWorkoutFetchError(res, data, 'Could not load planned workouts');
  }
  return {
    ok: true,
    data: Array.isArray(data.events) ? (data.events as IntervalsCalendarWorkoutEvent[]) : [],
  };
}

export async function fetchIntervalsLibraryWorkouts(): Promise<
  IntervalsWorkoutFetchResult<IntervalsLibraryFolder[]>
> {
  if (isOfflineDesktopRuntime()) {
    return {
      ok: false,
      needsReauth: false,
      status: 0,
      error: 'Intervals.icu workout sync requires the web server.',
    };
  }
  const res = await fetch('/api/intervals/workouts/library', {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok || !data || data.ok === false) {
    return handleWorkoutFetchError(res, data, 'Could not load workout library');
  }
  return {
    ok: true,
    data: Array.isArray(data.folders) ? (data.folders as IntervalsLibraryFolder[]) : [],
  };
}

export async function fetchIntervalsLibraryWorkoutById(
  workoutId: string
): Promise<IntervalsWorkoutFetchResult<IntervalsLibraryWorkoutItem>> {
  if (isOfflineDesktopRuntime()) {
    return {
      ok: false,
      needsReauth: false,
      status: 0,
      error: 'Intervals.icu workout sync requires the web server.',
    };
  }
  const res = await fetch(`/api/intervals/workouts/library/${encodeURIComponent(workoutId)}`, {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok || !data || data.ok === false || !data.workout) {
    return handleWorkoutFetchError(res, data, 'Could not load workout details');
  }
  return {
    ok: true,
    data: data.workout as IntervalsLibraryWorkoutItem,
  };
}
