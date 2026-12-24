import type { ReleaseAssetInfo, ReleaseInfo } from '../../shared/updateTypes.js';
import { extractImportantHighlights, inferChannelFromVersion, parseSemVer } from './versionCompare.js';

const DEFAULT_GITHUB_REPO = 'afonsobmedeiros/EddyEditor';
const DEFAULT_TIMEOUT_MS = 3500;

interface GitHubReleaseApiItem {
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
    size?: number;
  }>;
}

export interface FetchReleasesOptions {
  repo?: string;
  timeoutMs?: number;
}

export async function fetchGitHubReleases(opts: FetchReleasesOptions = {}): Promise<ReleaseInfo[]> {
  const repo = opts.repo || DEFAULT_GITHUB_REPO;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = `https://api.github.com/repos/${repo}/releases?per_page=30`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'EddyEditor-Updater',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
    }
    const rawList = (await res.json()) as GitHubReleaseApiItem[];
    if (!Array.isArray(rawList)) return [];

    const parsed: ReleaseInfo[] = [];
    for (const item of rawList) {
      // Only consider tags that have been formally published as a GitHub Release (ignore drafts & unpublished)
      if (item.draft || !item.published_at) continue;
      const tagName = (item.tag_name || '').trim();
      const semver = parseSemVer(tagName);
      if (!semver) continue;
      const body = item.body || '';
      const highlights = extractImportantHighlights(body);
      const assets: ReleaseAssetInfo[] = (item.assets || [])
        .filter((a) => Boolean(a.name && a.browser_download_url))
        .map((a) => ({
          name: a.name!,
          downloadUrl: a.browser_download_url!,
          size: typeof a.size === 'number' ? a.size : 0,
        }));

      parsed.push({
        tagName,
        version: semver.raw,
        channel: inferChannelFromVersion(semver.raw, Boolean(item.prerelease)),
        name: (item.name || tagName).trim(),
        body,
        publishedAt: item.published_at || '',
        htmlUrl: item.html_url || '',
        prerelease: Boolean(item.prerelease),
        hasImportantChanges: highlights.length > 0,
        importantHighlights: highlights,
        assets,
      });
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}
