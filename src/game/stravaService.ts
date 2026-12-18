/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const STRAVA_CONFIG_STORAGE_KEY = 'chasse_patate_strava_config_v1';
const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const STRAVA_AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
const DEFAULT_REFRESH_WINDOW_SEC = 300;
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
  callbackUrl: string | null;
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

export interface StravaStoredConfig {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  athleteName: string;
}

export interface StravaStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

// Keep opaque sealed Strava server session handle strictly in memory
let inMemoryStravaSessionToken: string | null = null;

function isOfflineDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return true;
  return window.location.protocol === 'file:';
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ChassePatate',
    ...(extra || {}),
  };
  if (inMemoryStravaSessionToken) {
    headers.Authorization = `Bearer ${inMemoryStravaSessionToken}`;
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

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDefaultStorage(storageArg?: StravaStorageLike | null): StravaStorageLike | null {
  if (storageArg !== undefined) return storageArg;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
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

/**
 * Builds the Strava OAuth 2.0 authorization URL requesting `activity:write` scope.
 */
export function getStravaAuthUrl(
  clientId: string,
  redirectUri: string,
  state?: string
): string {
  const url = new URL(STRAVA_AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId.trim());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri.trim());
  url.searchParams.set('approval_prompt', 'force');
  url.searchParams.set('scope', 'activity:write');
  if (state && state.trim()) {
    url.searchParams.set('state', state.trim());
  }
  return url.toString();
}

/**
 * Extracts a Strava OAuth authorization code from either a full pasted redirect URL
 * or a bare authorization code string.
 */
export function extractStravaAuthCode(input: string): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?')) {
    try {
      const normalized = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://callback.local/${trimmed.startsWith('?') ? trimmed : `?${trimmed}`}`;
      const parsed = new URL(normalized);
      if (parsed.searchParams.get('error')) {
        return null;
      }
      const code = parsed.searchParams.get('code')?.trim();
      return code ? code : null;
    } catch {
      return null;
    }
  }

  if (/\s/.test(trimmed) || trimmed.includes('=')) {
    return null;
  }
  return trimmed;
}

export function loadStravaConfig(storageArg?: StravaStorageLike | null): StravaStoredConfig {
  const storage = getDefaultStorage(storageArg);
  const empty: StravaStoredConfig = {
    clientId: '',
    clientSecret: '',
    redirectUri: '',
    accessToken: '',
    refreshToken: '',
    expiresAt: 0,
    athleteName: '',
  };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(STRAVA_CONFIG_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<StravaStoredConfig>;
    return {
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
      clientSecret: typeof parsed.clientSecret === 'string' ? parsed.clientSecret : '',
      redirectUri: typeof parsed.redirectUri === 'string' ? parsed.redirectUri : '',
      accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : '',
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
      expiresAt:
        typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)
          ? parsed.expiresAt
          : 0,
      athleteName: typeof parsed.athleteName === 'string' ? parsed.athleteName : '',
    };
  } catch {
    return empty;
  }
}

export function saveStravaConfig(
  patch: Partial<StravaStoredConfig>,
  storageArg?: StravaStorageLike | null
): StravaStoredConfig {
  const storage = getDefaultStorage(storageArg);
  const current = loadStravaConfig(storage);
  const next: StravaStoredConfig = {
    ...current,
    ...patch,
  };
  if (storage) {
    storage.setItem(STRAVA_CONFIG_STORAGE_KEY, JSON.stringify(next));
  }
  return next;
}

export function clearStravaTokens(storageArg?: StravaStorageLike | null): StravaStoredConfig {
  return saveStravaConfig(
    {
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      athleteName: '',
    },
    storageArg
  );
}

export function isStravaConnected(storageArg?: StravaStorageLike | null): boolean {
  const cfg = loadStravaConfig(storageArg);
  return Boolean(cfg.accessToken && cfg.refreshToken);
}

function resolveAthleteDisplayName(rawAthlete: unknown): string {
  if (!rawAthlete || typeof rawAthlete !== 'object') return 'Strava Athlete';
  const a = rawAthlete as {
    firstname?: unknown;
    lastname?: unknown;
    username?: unknown;
    id?: unknown;
  };
  const fullName = [a.firstname, a.lastname]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join(' ')
    .trim();
  if (fullName) return fullName;
  if (typeof a.username === 'string' && a.username.trim()) return a.username.trim();
  if (a.id != null) return `Athlete ${String(a.id)}`;
  return 'Strava Athlete';
}

export async function exchangeStravaCode(
  code: string,
  options?: {
    storage?: StravaStorageLike | null;
    fetchImpl?: typeof fetch;
    clientId?: string;
    clientSecret?: string;
  }
): Promise<StravaStoredConfig> {
  const storage = getDefaultStorage(options?.storage);
  const fetchFn = options?.fetchImpl ?? fetch;
  const cfg = loadStravaConfig(storage);
  const clientId = (options?.clientId ?? cfg.clientId).trim();
  const clientSecret = (options?.clientSecret ?? cfg.clientSecret).trim();

  if (!clientId || !clientSecret) {
    throw new Error('Strava client credentials are missing.');
  }

  const res = await fetchFn(`${STRAVA_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code: code.trim(),
      grant_type: 'authorization_code',
    }),
  });

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !data || typeof data.access_token !== 'string') {
    const msg =
      (data && typeof data.message === 'string' && data.message) ||
      `Strava token exchange failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  return saveStravaConfig(
    {
      clientId,
      clientSecret,
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : cfg.refreshToken,
      expiresAt:
        typeof data.expires_at === 'number' && Number.isFinite(data.expires_at)
          ? data.expires_at
          : Math.floor(Date.now() / 1000) + Number(data.expires_in || 21600),
      athleteName: resolveAthleteDisplayName(data.athlete),
    },
    storage
  );
}

export async function getValidStravaAccessToken(options?: {
  storage?: StravaStorageLike | null;
  fetchImpl?: typeof fetch;
  nowEpochSec?: number;
}): Promise<string> {
  const storage = getDefaultStorage(options?.storage);
  const fetchFn = options?.fetchImpl ?? fetch;
  const cfg = loadStravaConfig(storage);
  const nowSec = options?.nowEpochSec ?? Math.floor(Date.now() / 1000);

  if (!cfg.accessToken) {
    throw new Error('Strava is not connected.');
  }

  const needsRefresh = cfg.expiresAt > 0 && cfg.expiresAt - nowSec <= DEFAULT_REFRESH_WINDOW_SEC;
  if (!needsRefresh) {
    return cfg.accessToken;
  }

  if (!cfg.refreshToken || !cfg.clientId || !cfg.clientSecret) {
    throw new Error('Strava session expired and cannot be refreshed.');
  }

  const res = await fetchFn(`${STRAVA_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: cfg.refreshToken,
    }),
  });

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !data || typeof data.access_token !== 'string') {
    const msg =
      (data && typeof data.message === 'string' && data.message) ||
      `Strava token refresh failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }

  const updated = saveStravaConfig(
    {
      accessToken: data.access_token,
      refreshToken:
        typeof data.refresh_token === 'string' && data.refresh_token
          ? data.refresh_token
          : cfg.refreshToken,
      expiresAt:
        typeof data.expires_at === 'number' && Number.isFinite(data.expires_at)
          ? data.expires_at
          : nowSec + Number(data.expires_in || 21600),
    },
    storage
  );

  return updated.accessToken;
}

export async function uploadFitDirectToStrava(
  params: {
    fitBlob: Blob;
    filename: string;
    name: string;
    description?: string;
    externalId?: string;
    onStageChange?: (stage: StravaUploadStage) => void;
    pollIntervalMs?: number;
    maxPollAttempts?: number;
  },
  options?: {
    storage?: StravaStorageLike | null;
    fetchImpl?: typeof fetch;
    nowEpochSec?: number;
  }
): Promise<StravaUploadResult> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = params.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;

  params.onStageChange?.('uploading');
  const token = await getValidStravaAccessToken(options);

  const formData = new FormData();
  formData.append('file', params.fitBlob, params.filename);
  formData.append('data_type', 'fit');
  formData.append('sport_type', 'VirtualRide');
  formData.append('name', params.name);
  if (params.description) {
    formData.append('description', params.description);
  }
  formData.append('external_id', params.externalId || `chasse-patate-${Date.now()}.fit`);

  const uploadRes = await fetchFn(`${STRAVA_API_BASE}/uploads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    body: formData,
  });

  const uploadData = (await uploadRes.json().catch(() => null)) as Record<string, unknown> | null;
  if (!uploadRes.ok || !uploadData) {
    const rawErr =
      (uploadData && typeof uploadData.error === 'string' && uploadData.error) ||
      (uploadData && typeof uploadData.message === 'string' && uploadData.message) ||
      `Strava upload failed (HTTP ${uploadRes.status}).`;
    throw new Error(formatDuplicateOrStravaError(rawErr));
  }

  if (typeof uploadData.error === 'string' && uploadData.error.trim()) {
    throw new Error(formatDuplicateOrStravaError(uploadData.error));
  }

  const immediateActivityId =
    uploadData.activity_id != null ? String(uploadData.activity_id) : null;
  const idStr =
    typeof uploadData.id_str === 'string' && uploadData.id_str
      ? uploadData.id_str
      : uploadData.id != null
      ? String(uploadData.id)
      : null;

  if (immediateActivityId) {
    return {
      status: 'ready',
      activityId: immediateActivityId,
      activityUrl: sanitizeStravaActivityUrl(null, immediateActivityId),
      idStr,
      name: params.name,
    };
  }

  if (!idStr) {
    throw new Error('Strava did not return an upload tracking ID.');
  }

  params.onStageChange?.('processing');

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    if (attempt > 0 || pollIntervalMs > 0) {
      await sleep(pollIntervalMs);
    }

    const pollRes = await fetchFn(`${STRAVA_API_BASE}/uploads/${encodeURIComponent(idStr)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });

    const pollData = (await pollRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!pollRes.ok || !pollData) {
      throw new Error(
        (pollData && typeof pollData.message === 'string' && pollData.message) ||
          `Failed to check Strava upload status (HTTP ${pollRes.status}).`
      );
    }

    if (typeof pollData.error === 'string' && pollData.error.trim()) {
      throw new Error(formatDuplicateOrStravaError(pollData.error));
    }

    if (pollData.activity_id != null) {
      const activityId = String(pollData.activity_id);
      return {
        status: 'ready',
        activityId,
        activityUrl: sanitizeStravaActivityUrl(null, activityId),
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
      callbackUrl: null,
      offlineReason:
        'Strava OAuth requires the Chasse Patate web server. Your 5 local FIT backups remain available offline.',
    };
  }

  try {
    const res = await fetch('/api/strava/status', {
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
        offlineReason: 'Strava sync server is currently unavailable.',
      };
    }

    const connected = Boolean(data.connected);
    if (!connected) {
      inMemoryStravaSessionToken = null;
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
 * Initiates the Strava OAuth 2.0 sign-in popup (mirroring connectIntervalsOAuth).
 */
export async function connectStravaOAuth(): Promise<StravaAthlete> {
  if (isOfflineDesktopRuntime()) {
    throw new Error('Strava OAuth is only available when running via the web server.');
  }

  const urlRes = await fetch('/api/strava/auth/url', {
    method: 'GET',
    credentials: 'include',
    headers: buildAuthHeaders({ Accept: 'application/json' }),
  });

  const urlData = await parseJsonSafe(urlRes);
  if (!urlRes.ok || !urlData || typeof urlData.url !== 'string') {
    const msg =
      (urlData && typeof urlData.error === 'string' && urlData.error) ||
      'Strava OAuth is not configured on this server.';
    throw new Error(msg);
  }

  const width = 560;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  const popup = window.open(
    urlData.url,
    'strava_oauth',
    `width=${width},height=${height},left=${left},top=${top},noopener=no,noreferrer=no`
  );

  if (!popup) {
    throw new Error(
      'Sign-in popup was blocked by your browser. Please allow popups for this site and click Connect Strava again.'
    );
  }

  return await new Promise<StravaAthlete>((resolve, reject) => {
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
    }, 600);

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as
        | {
            type?: string;
            sessionToken?: string;
            athlete?: StravaAthlete;
            error?: string;
          }
        | undefined;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'STRAVA_OAUTH_SUCCESS' && payload.athlete?.id) {
        if (typeof payload.sessionToken === 'string' && payload.sessionToken) {
          inMemoryStravaSessionToken = payload.sessionToken;
        }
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
}

export async function exchangeStravaRedirectCode(code: string): Promise<StravaAthlete> {
  const res = await fetch('/api/strava/auth/exchange', {
    method: 'POST',
    credentials: 'include',
    headers: buildAuthHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: JSON.stringify({ code }),
  });

  const data = await parseJsonSafe(res);
  const athleteObj =
    data?.athlete && typeof data.athlete === 'object'
      ? (data.athlete as { id?: unknown; name?: unknown })
      : null;

  if (!res.ok || !data || !athleteObj?.id) {
    const msg =
      (data && typeof data.error === 'string' && data.error) ||
      'Could not complete Strava sign-in.';
    throw new Error(msg);
  }

  if (typeof data.sessionToken === 'string' && data.sessionToken) {
    inMemoryStravaSessionToken = data.sessionToken;
  }

  return {
    id: String(athleteObj.id),
    name: String(athleteObj.name || athleteObj.id),
  };
}

export async function disconnectStrava(): Promise<void> {
  inMemoryStravaSessionToken = null;
  if (isOfflineDesktopRuntime()) return;
  try {
    await fetch('/api/strava/disconnect', {
      method: 'POST',
      credentials: 'include',
      headers: buildAuthHeaders({ Accept: 'application/json' }),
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
    headers: buildAuthHeaders({
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
    }),
    body: rawBuffer,
  });

  const data = await parseJsonSafe(res);
  if (data && typeof data.refreshedSessionToken === 'string' && data.refreshedSessionToken) {
    inMemoryStravaSessionToken = data.refreshedSessionToken;
  }

  if (!res.ok || !data) {
    if (res.status === 401) {
      inMemoryStravaSessionToken = null;
    }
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
      headers: buildAuthHeaders({ Accept: 'application/json' }),
    });

    const pollData = await parseJsonSafe(pollRes);
    if (
      pollData &&
      typeof pollData.refreshedSessionToken === 'string' &&
      pollData.refreshedSessionToken
    ) {
      inMemoryStravaSessionToken = pollData.refreshedSessionToken;
    }

    if (!pollRes.ok || !pollData) {
      if (pollRes.status === 401) {
        inMemoryStravaSessionToken = null;
      }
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
