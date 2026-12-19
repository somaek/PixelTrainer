/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLL_ATTEMPTS = 20;

export interface StravaAthlete {
  id: string;
  name: string;
}

export interface StravaStatus {
  available: boolean;
  configured: boolean;
  connected: boolean;
  athlete: StravaAthlete | null;
  offlineReason?: string;
}

export type StravaUploadStage = 'uploading' | 'processing';

export interface StravaUploadResult {
  status: 'ready' | 'processing_timeout';
  activityId: string | null;
  activityUrl: string;
  idStr?: string | null;
  name: string;
  message?: string;
}

export type StravaConnectResult =
  | { status: 'connected'; athlete: StravaAthlete }
  | { status: 'redirecting' };

export interface StravaRedirectFeedback {
  handled: boolean;
  connected?: boolean;
  error?: string;
}

function isOfflineDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return true;
  return window.location.protocol === 'file:';
}

function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function buildRequestHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'X-Requested-With': 'ChassePatate',
    ...(extra || {}),
  };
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

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuplicateOrStravaError(rawError: string): string {
  const msg = String(rawError || '').trim();
  if (!msg) return 'Strava upload failed.';
  if (msg.toLowerCase().includes('duplicate')) {
    return `Duplicate activity detected on Strava (${msg}).`;
  }
  return msg;
}

export function sanitizeStravaActivityUrl(rawUrl: unknown, activityId?: string | null): string {
  if (typeof rawUrl === 'string' && rawUrl.startsWith('https://www.strava.com/activities/')) {
    return rawUrl;
  }
  if (activityId) {
    return `https://www.strava.com/activities/${encodeURIComponent(activityId)}`;
  }
  return 'https://www.strava.com/athlete/training';
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return typeof window !== 'undefined' && origin === window.location.origin;
}

function isValidStravaAuthorizeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === 'https://www.strava.com' && parsed.pathname === '/oauth/authorize';
  } catch {
    return false;
  }
}

/**
 * Reads and clears query parameters left by a same-tab Strava OAuth redirect fallback.
 */
export function consumeStravaRedirectStatus(): StravaRedirectFeedback {
  if (typeof window === 'undefined' || !window.location.search) {
    return { handled: false };
  }

  const params = new URLSearchParams(window.location.search);
  const authStatus = params.get('strava_auth');
  if (authStatus !== 'connected' && authStatus !== 'error') {
    return { handled: false };
  }

  const errorText = params.get('strava_error')?.trim() || undefined;
  params.delete('strava_auth');
  params.delete('strava_error');

  const remaining = params.toString();
  const cleanUrl = `${window.location.pathname}${remaining ? `?${remaining}` : ''}${window.location.hash}`;
  try {
    window.history.replaceState(null, '', cleanUrl);
  } catch {
    // Ignore history replace errors
  }

  if (authStatus === 'connected') {
    return { handled: true, connected: true };
  }
  return {
    handled: true,
    connected: false,
    error: errorText || 'Could not complete Strava sign-in. Please try again.',
  };
}

/**
 * Fetches server-backed Strava OAuth configuration and connection state.
 */
export async function fetchStravaStatus(): Promise<StravaStatus> {
  if (isOfflineDesktopRuntime()) {
    return {
      available: false,
      configured: false,
      connected: false,
      athlete: null,
      offlineReason:
        'Strava sync requires the web version of Chasse Patate. Your 5 local FIT backups remain available offline.',
    };
  }

  try {
    const res = await fetch('/api/strava/status', {
      method: 'GET',
      credentials: 'include',
      headers: buildRequestHeaders({ Accept: 'application/json' }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok || !data) {
      return {
        available: false,
        configured: false,
        connected: false,
        athlete: null,
        offlineReason: 'Strava sync is temporarily unavailable.',
      };
    }

    const connected = Boolean(data.connected);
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
    };
  } catch {
    return {
      available: false,
      configured: false,
      connected: false,
      athlete: null,
      offlineReason: 'Could not reach the sync server right now.',
    };
  }
}

/**
 * Initiates the Strava OAuth 2.0 sign-in popup directly to strava.com/oauth/authorize.
 * When running top-level (e.g., Vercel) and a browser blocks the popup, automatically
 * falls back to a same-tab redirect to Strava and returns back to the app after approval.
 */
export async function connectStravaOAuth(): Promise<StravaConnectResult> {
  if (isOfflineDesktopRuntime()) {
    throw new Error('Strava sign-in is only available when running via the web app.');
  }

  const urlRes = await fetch('/api/strava/auth/url', {
    method: 'GET',
    credentials: 'include',
    headers: buildRequestHeaders({ Accept: 'application/json' }),
  });

  const urlData = await parseJsonSafe(urlRes);
  if (!urlRes.ok || !urlData || typeof urlData.url !== 'string') {
    const msg =
      (urlData && typeof urlData.error === 'string' && urlData.error) ||
      'Strava sync is currently unavailable.';
    throw new Error(msg);
  }

  if (!isValidStravaAuthorizeUrl(urlData.url)) {
    throw new Error('Received an invalid Strava authorization URL.');
  }

  const width = 560;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  // Do NOT pass noopener/noreferrer here: modern browsers treat their presence as truthy and sever window.opener.
  const popup = window.open(
    urlData.url,
    'strava_oauth',
    `width=${width},height=${height},left=${left},top=${top}`
  );

  if (!popup) {
    if (!isEmbeddedIframe()) {
      window.location.assign(urlData.url);
      return { status: 'redirecting' };
    }
    throw new Error(
      'Sign-in popup was blocked by your browser. Please allow popups for this site and click Connect Strava again.'
    );
  }

  const athlete = await new Promise<StravaAthlete>((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error('Strava sign-in timed out. Please try connecting again.'));
    }, 5 * 60 * 1000);

    const pollClosedId = window.setInterval(() => {
      try {
        if (popup.closed && !settled) {
          cleanup();
          fetchStravaStatus()
            .then((status) => {
              if (status.connected && status.athlete) {
                resolve(status.athlete);
              } else {
                reject(new Error('Strava sign-in window was closed before completing.'));
              }
            })
            .catch(() => {
              reject(new Error('Strava sign-in window was closed before completing.'));
            });
        }
      } catch {
        // Ignore cross-origin window inspection errors
      }
    }, 500);

    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (event.source !== popup) return;
      const payload = event.data as
        | {
            type?: string;
            athlete?: StravaAthlete;
            error?: string;
          }
        | undefined;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'STRAVA_OAUTH_SUCCESS' && payload.athlete?.id) {
        cleanup();
        resolve({
          id: String(payload.athlete.id),
          name: String(payload.athlete.name || payload.athlete.id),
        });
      } else if (payload.type === 'STRAVA_OAUTH_ERROR') {
        cleanup();
        reject(new Error(payload.error || 'Strava sign-in failed.'));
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

  return { status: 'connected', athlete };
}

export async function disconnectStrava(): Promise<void> {
  if (isOfflineDesktopRuntime()) return;
  try {
    await fetch('/api/strava/disconnect', {
      method: 'POST',
      credentials: 'include',
      headers: buildRequestHeaders({ Accept: 'application/json' }),
    });
  } catch {
    // Local disconnect still succeeds
  }
}

/**
 * Uploads a .fit binary (or Blob) to Strava as `VirtualRide` via the server proxy
 * and polls Strava's upload endpoint (`id_str`) every 1500ms (max 20 attempts).
 */
export async function uploadFitToStrava(params: {
  bytes?: Uint8Array;
  fitBlob?: Blob;
  filename: string;
  name: string;
  description?: string;
  externalId?: string;
  onStageChange?: (stage: StravaUploadStage) => void;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}): Promise<StravaUploadResult> {
  params.onStageChange?.('uploading');

  let rawBuffer: ArrayBuffer;
  if (params.bytes) {
    const copy = new Uint8Array(params.bytes.byteLength);
    copy.set(params.bytes);
    rawBuffer = copy.buffer;
  } else if (params.fitBlob) {
    rawBuffer = await params.fitBlob.arrayBuffer();
  } else {
    throw new Error('FIT file bytes are required for Strava upload.');
  }

  const query = new URLSearchParams({
    filename: params.filename,
    name: params.name,
    description: params.description || '',
    externalId: params.externalId || `chasse-patate-${Date.now()}.fit`,
  });

  const res = await fetch(`/api/strava/upload?${query.toString()}`, {
    method: 'POST',
    credentials: 'include',
    headers: buildRequestHeaders({
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    }),
    body: rawBuffer,
  });

  const data = await parseJsonSafe(res);

  if (!res.ok || !data) {
    const msg =
      (data && typeof data.error === 'string' && data.error) ||
      `Strava upload failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  const immediateId = typeof data.activityId === 'string' ? data.activityId : null;
  const idStr = typeof data.idStr === 'string' ? data.idStr : null;
  if (immediateId) {
    return {
      status: 'ready',
      activityId: immediateId,
      activityUrl: sanitizeStravaActivityUrl(data.activityUrl, immediateId),
      idStr,
      name: typeof data.name === 'string' ? data.name : params.name,
    };
  }

  if (!idStr) {
    throw new Error('Strava did not return an upload ID to track processing.');
  }

  params.onStageChange?.('processing');

  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = params.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    await sleep(pollIntervalMs);

    const pollRes = await fetch(`/api/strava/uploads/${encodeURIComponent(idStr)}`, {
      method: 'GET',
      credentials: 'include',
      headers: buildRequestHeaders({ Accept: 'application/json' }),
    });

    const pollData = await parseJsonSafe(pollRes);

    if (!pollRes.ok || !pollData) {
      const msg =
        (pollData && typeof pollData.error === 'string' && pollData.error) ||
        `Failed to check Strava upload status (HTTP ${pollRes.status}).`;
      throw new Error(msg);
    }

    if (typeof pollData.error === 'string' && pollData.error.trim()) {
      throw new Error(formatDuplicateOrStravaError(pollData.error));
    }

    const activityId =
      typeof pollData.activityId === 'string' && pollData.activityId ? pollData.activityId : null;
    if (activityId) {
      return {
        status: 'ready',
        activityId,
        activityUrl: sanitizeStravaActivityUrl(pollData.activityUrl, activityId),
        idStr,
        name: params.name,
      };
    }
  }

  return {
    status: 'processing_timeout',
    activityId: null,
    activityUrl: 'https://www.strava.com/athlete/training',
    idStr,
    name: params.name,
    message: 'Still processing on Strava — check your Strava feed in a moment.',
  };
}
