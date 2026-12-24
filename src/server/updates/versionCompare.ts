import type { ReleaseInfo, UpdateChannel } from '../../shared/updateTypes.js';

export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  channel: UpdateChannel;
  raw: string;
}

export function inferChannelFromVersion(version: string, isPrereleaseFlag = false): UpdateChannel {
  const lower = version.trim().toLowerCase();
  if (/(?:^|[-.])(dev|canary|nightly|alpha)(?:[.-]|\d|$)/.test(lower)) {
    return 'dev';
  }
  if (/(?:^|[-.])(beta|preview|rc)(?:[.-]|\d|$)/.test(lower) || isPrereleaseFlag) {
    return 'beta';
  }
  return 'stable';
}

export function parseSemVer(input: string): ParsedSemVer | null {
  const cleaned = input.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const preStr = match[4] || '';
  const prerelease = preStr ? preStr.split('.') : [];
  return {
    major,
    minor,
    patch,
    prerelease,
    channel: inferChannelFromVersion(cleaned, prerelease.length > 0),
    raw: cleaned,
  };
}

/**
 * Compares two SemVer strings.
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareSemVer(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (!pa || !pb) {
    return a.localeCompare(b);
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  // Release without prerelease has higher precedence than one with prerelease
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    const numA = /^\d+$/.test(idA) ? Number(idA) : null;
    const numB = /^\d+$/.test(idB) ? Number(idB) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = idA.localeCompare(idB);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

/**
 * Channel eligibility:
 * - stable: only stable releases
 * - beta: stable + beta releases
 * - dev: stable + beta + dev releases
 */
export function isReleaseEligibleForChannel(releaseChannel: UpdateChannel, targetChannel: UpdateChannel): boolean {
  if (targetChannel === 'dev') return true;
  if (targetChannel === 'beta') return releaseChannel === 'stable' || releaseChannel === 'beta';
  return releaseChannel === 'stable';
}

export function extractImportantHighlights(markdownBody: string): string[] {
  if (!markdownBody) return [];
  const lines = markdownBody.split(/\r?\n/);
  const highlights: string[] = [];
  let inImportantSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,4}\s+.*(importante|important|breaking)/i.test(line)) {
      inImportantSection = true;
      continue;
    }
    if (inImportantSection && /^#{1,4}\s+/.test(line)) {
      inImportantSection = false;
    }
    if (
      inImportantSection &&
      (line.startsWith('- ') || line.startsWith('* ') || line.startsWith('> '))
    ) {
      highlights.push(line.replace(/^[-*>]\s+/, '').trim());
    } else if (/\[(importante|important|breaking)\]/i.test(line) || />\s*\[!(IMPORTANT|WARNING|CAUTION)\]/i.test(line)) {
      highlights.push(line.replace(/^[-*>]\s+/, '').trim());
    }
  }
  return highlights;
}

export function filterAndSortReleasesForChannel(
  releases: ReleaseInfo[],
  channel: UpdateChannel,
): ReleaseInfo[] {
  return releases
    .filter((r) => isReleaseEligibleForChannel(r.channel, channel))
    .sort((a, b) => compareSemVer(b.version, a.version));
}

export function getAccumulatedReleaseNotes(
  releases: ReleaseInfo[],
  fromVersion: string,
  toVersion: string,
  channel: UpdateChannel,
): ReleaseInfo[] {
  return filterAndSortReleasesForChannel(releases, channel).filter(
    (r) => compareSemVer(r.version, fromVersion) > 0 && compareSemVer(r.version, toVersion) <= 0,
  );
}
