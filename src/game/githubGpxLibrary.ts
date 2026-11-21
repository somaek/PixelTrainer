/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface GithubGpxEntry {
  id: string;
  path: string;
  name: string;
  fileName: string;
  folder: string;
  rawUrl: string;
  htmlUrl: string;
}

export interface GithubGpxLibraryResult {
  entries: GithubGpxEntry[];
  folders: string[];
  fetchedAt: number;
  fromCache: boolean;
}

const GITHUB_OWNER = 'somaek';
const GITHUB_REPO = 'somaek.github.io';
const GITHUB_BRANCH = 'main';
const GPX_ROOT_PREFIX = 'gpx/Pro Bike Races/';
const ROOT_FOLDER_LABEL = 'Pro Bike Races';

const CACHE_KEY = 'velopixel_github_gpx_index_v1';
const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours soft TTL to protect GitHub API rate limit

interface CachedLibraryPayload {
  fetchedAt: number;
  entries: GithubGpxEntry[];
}

function encodeGithubPathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function parseGithubTreeToEntries(
  treeItems: Array<{ path: string; type: string }>
): GithubGpxEntry[] {
  const entries: GithubGpxEntry[] = [];

  for (const item of treeItems) {
    if (item.type !== 'blob') continue;
    if (!item.path.startsWith(GPX_ROOT_PREFIX)) continue;
    if (!item.path.toLowerCase().endsWith('.gpx')) continue;

    const relative = item.path.slice(GPX_ROOT_PREFIX.length);
    const parts = relative.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    const fileName = parts[parts.length - 1];
    const folder = parts.length > 1 ? parts.slice(0, -1).join(' / ') : ROOT_FOLDER_LABEL;
    const displayName = fileName.replace(/\.gpx$/i, '');
    const encodedPath = encodeGithubPathSegments(item.path);

    entries.push({
      id: item.path,
      path: item.path,
      name: displayName,
      fileName,
      folder,
      rawUrl: `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${encodedPath}`,
      htmlUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/blob/${GITHUB_BRANCH}/${encodedPath}`,
    });
  }

  // Sort subfolders first or cleanly alphabetically by folder then name
  entries.sort((a, b) => {
    if (a.folder !== b.folder) {
      if (a.folder === ROOT_FOLDER_LABEL) return -1;
      if (b.folder === ROOT_FOLDER_LABEL) return 1;
      return a.folder.localeCompare(b.folder);
    }
    return a.name.localeCompare(b.name);
  });

  return entries;
}

export function extractFolders(entries: GithubGpxEntry[]): string[] {
  const set = new Set<string>();
  for (const entry of entries) {
    set.add(entry.folder);
  }
  const list = Array.from(set);
  list.sort((a, b) => {
    if (a === ROOT_FOLDER_LABEL) return -1;
    if (b === ROOT_FOLDER_LABEL) return 1;
    return a.localeCompare(b);
  });
  return list;
}

function readCachedLibrary(): CachedLibraryPayload | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedLibraryPayload;
    if (!Array.isArray(parsed.entries) || typeof parsed.fetchedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedLibrary(payload: CachedLibraryPayload): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota issues for index cache
  }
}

export async function fetchGithubGpxLibrary(
  forceRefresh = false
): Promise<GithubGpxLibraryResult> {
  const cached = readCachedLibrary();
  const now = Date.now();

  if (!forceRefresh && cached && now - cached.fetchedAt < CACHE_TTL_MS && cached.entries.length > 0) {
    return {
      entries: cached.entries,
      folders: extractFolders(cached.entries),
      fetchedAt: cached.fetchedAt,
      fromCache: true,
    };
  }

  try {
    const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${GITHUB_BRANCH}?recursive=1`;
    const res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
      },
    });

    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        if (cached && cached.entries.length > 0) {
          return {
            entries: cached.entries,
            folders: extractFolders(cached.entries),
            fetchedAt: cached.fetchedAt,
            fromCache: true,
          };
        }
        throw new Error('GitHub API rate limit reached. Try again shortly or upload a local .gpx file.');
      }
      throw new Error(`Could not load Pro Bike Races index (HTTP ${res.status}).`);
    }

    const data = (await res.json()) as {
      tree?: Array<{ path: string; type: string }>;
      truncated?: boolean;
    };

    if (!Array.isArray(data.tree)) {
      throw new Error('Unexpected GitHub response format.');
    }

    const entries = parseGithubTreeToEntries(data.tree);
    const payload: CachedLibraryPayload = {
      fetchedAt: now,
      entries,
    };
    writeCachedLibrary(payload);

    return {
      entries,
      folders: extractFolders(entries),
      fetchedAt: now,
      fromCache: false,
    };
  } catch (err: any) {
    if (cached && cached.entries.length > 0 && !forceRefresh) {
      return {
        entries: cached.entries,
        folders: extractFolders(cached.entries),
        fetchedAt: cached.fetchedAt,
        fromCache: true,
      };
    }
    throw new Error(
      err?.message || 'Unable to reach GitHub Pro Bike Races repository. Check your network connection.'
    );
  }
}

export async function fetchGithubGpxXml(entry: GithubGpxEntry): Promise<string> {
  const res = await fetch(entry.rawUrl);
  if (!res.ok) {
    throw new Error(`Failed to download ${entry.fileName} (HTTP ${res.status}).`);
  }
  const xml = await res.text();
  if (!xml || !xml.trim()) {
    throw new Error(`${entry.fileName} is empty.`);
  }
  return xml;
}
