/**
 * Provider-Agnostic Git Hosting Integration (GitHub default, GitLab native, Custom/Generic).
 * - Zero external dependencies (uses Node built-in fetch).
 * - Tokens are read strictly from Eddy's encrypted secrets vault (~/.eddy/secrets.json) or env vars.
 * - Zero automatic background requests: all API calls are strictly on-demand.
 */

import type {
  GitHostingProviderKind,
  GitProviderProfile,
  GitPullRequestComment,
  GitPullRequestDetail,
  GitPullRequestInfo,
  GitStashFileDiff,
} from '../../shared/gitTypes.js';
import { getSecret } from '../secretsVault.js';

export const DEFAULT_GIT_PROVIDERS: GitProviderProfile[] = [
  {
    id: 'github-default',
    name: 'GitHub',
    kind: 'github',
    baseUrl: 'https://github.com',
    apiUrl: 'https://api.github.com',
    secretKey: 'git.provider.github.token',
    isDefault: true,
  },
  {
    id: 'gitlab-default',
    name: 'GitLab',
    kind: 'gitlab',
    baseUrl: 'https://gitlab.com',
    apiUrl: 'https://gitlab.com/api/v4',
    secretKey: 'git.provider.gitlab.token',
  },
];

export interface ParsedRemoteRepo {
  host: string;
  owner: string;
  repo: string;
  projectPath: string;
  webUrl: string;
  providerKind: GitHostingProviderKind;
  profile: GitProviderProfile;
}

export function parseRemoteUrl(
  remoteUrl: string,
  customProfiles: GitProviderProfile[] = [],
): ParsedRemoteRepo | null {
  const raw = remoteUrl.trim();
  if (!raw) return null;

  let host = '';
  let pathPart = '';

  const sshMatch = raw.match(/^(?:ssh:\/\/)?(?:[^@]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/);
  const httpMatch = raw.match(/^https?:\/\/(?:[^@]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/);

  if (httpMatch) {
    host = httpMatch[1].toLowerCase();
    pathPart = httpMatch[2].replace(/^\/+|\/+$/g, '');
  } else if (sshMatch) {
    host = sshMatch[1].toLowerCase();
    pathPart = sshMatch[2].replace(/^\/+|\/+$/g, '');
  } else {
    return null;
  }

  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const repo = segments[segments.length - 1];
  const owner = segments.slice(0, -1).join('/');
  const projectPath = `${owner}/${repo}`;

  const allProfiles = [...customProfiles, ...DEFAULT_GIT_PROVIDERS];
  const matchedProfile = allProfiles.find((p) => {
    try {
      return new URL(p.baseUrl).host.toLowerCase() === host;
    } catch {
      return false;
    }
  });

  let providerKind: GitHostingProviderKind = matchedProfile?.kind ?? 'custom';
  if (!matchedProfile) {
    if (host === 'github.com' || host.includes('github')) providerKind = 'github';
    else if (host === 'gitlab.com' || host.includes('gitlab')) providerKind = 'gitlab';
    else providerKind = 'custom';
  }

  const profile: GitProviderProfile = matchedProfile ?? {
    id: `auto-${host}`,
    name: host,
    kind: providerKind,
    baseUrl: `https://${host}`,
    apiUrl:
      providerKind === 'github'
        ? host === 'github.com'
          ? 'https://api.github.com'
          : `https://${host}/api/v3`
        : providerKind === 'gitlab'
          ? `https://${host}/api/v4`
          : undefined,
    secretKey: `git.provider.${providerKind}.token`,
  };

  const webBase = profile.baseUrl.replace(/\/+$/, '');
  return {
    host,
    owner,
    repo,
    projectPath,
    webUrl: `${webBase}/${projectPath}`,
    providerKind,
    profile,
  };
}

function resolveToken(profile: GitProviderProfile): string | null {
  if (profile.secretKey) {
    const val = getSecret('git', profile.secretKey);
    if (val && val.trim()) return val.trim();
  }
  if (profile.kind === 'github') {
    return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  }
  if (profile.kind === 'gitlab') {
    return process.env.GITLAB_TOKEN || process.env.GL_TOKEN || null;
  }
  return null;
}

async function apiJson<T>(url: string, headers: Record<string, string>, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'EddyEditor',
      ...headers,
    },
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { message: text };
  }
  if (!res.ok) {
    const msg =
      (parsed as { message?: string; error?: string }).message ||
      (parsed as { error?: string }).error ||
      `HTTP ${res.status}`;
    throw new Error(`Provider API error (${res.status}): ${msg}`);
  }
  return parsed as T;
}

export class GitHostingService {
  public async listPullRequests(
    remote: ParsedRemoteRepo,
    state: 'open' | 'closed' | 'all' = 'open',
  ): Promise<GitPullRequestInfo[]> {
    const token = resolveToken(remote.profile);
    if (remote.providerKind === 'github') {
      const apiBase = (remote.profile.apiUrl || 'https://api.github.com').replace(/\/+$/, '');
      const headers: Record<string, string> = { 'X-GitHub-Api-Version': '2022-11-28' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const rows = await apiJson<Array<Record<string, unknown>>>(
        `${apiBase}/repos/${remote.projectPath}/pulls?state=${state}&per_page=30`,
        headers,
      );
      return rows.map((r) => ({
        id: Number(r.id),
        number: Number(r.number),
        title: String(r.title || ''),
        state: r.merged_at ? 'merged' : (String(r.state || 'open') as 'open' | 'closed'),
        draft: Boolean(r.draft),
        author: String((r.user as { login?: string } | undefined)?.login || 'unknown'),
        sourceBranch: String((r.head as { ref?: string } | undefined)?.ref || ''),
        targetBranch: String((r.base as { ref?: string } | undefined)?.ref || ''),
        webUrl: String(r.html_url || ''),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
        commentsCount: Number(r.comments || 0),
        providerKind: 'github',
      }));
    }

    if (remote.providerKind === 'gitlab') {
      const apiBase = (remote.profile.apiUrl || `${remote.profile.baseUrl}/api/v4`).replace(/\/+$/, '');
      const headers: Record<string, string> = {};
      if (token) headers['PRIVATE-TOKEN'] = token;
      const glState = state === 'open' ? 'opened' : state;
      const encodedProject = encodeURIComponent(remote.projectPath);
      const rows = await apiJson<Array<Record<string, unknown>>>(
        `${apiBase}/projects/${encodedProject}/merge_requests?state=${glState}&per_page=30`,
        headers,
      );
      return rows.map((r) => ({
        id: Number(r.id),
        number: Number(r.iid),
        title: String(r.title || ''),
        state: r.state === 'merged' ? 'merged' : r.state === 'opened' ? 'open' : 'closed',
        draft: Boolean(r.draft || r.work_in_progress),
        author: String((r.author as { username?: string } | undefined)?.username || 'unknown'),
        sourceBranch: String(r.source_branch || ''),
        targetBranch: String(r.target_branch || ''),
        webUrl: String(r.web_url || ''),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
        commentsCount: Number(r.user_notes_count || 0),
        providerKind: 'gitlab',
      }));
    }

    throw new Error(
      `Provider "${remote.profile.name}" is configured as a custom/generic Git remote without PR/MR API support. Use the web URL (${remote.webUrl}) or configure it as GitHub/GitLab in Settings.`,
    );
  }

  public async getPullRequestDetail(remote: ParsedRemoteRepo, prNumber: number): Promise<GitPullRequestDetail> {
    const token = resolveToken(remote.profile);
    if (remote.providerKind === 'github') {
      const apiBase = (remote.profile.apiUrl || 'https://api.github.com').replace(/\/+$/, '');
      const headers: Record<string, string> = { 'X-GitHub-Api-Version': '2022-11-28' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const [pr, filesRaw, commentsRaw] = await Promise.all([
        apiJson<Record<string, unknown>>(`${apiBase}/repos/${remote.projectPath}/pulls/${prNumber}`, headers),
        apiJson<Array<Record<string, unknown>>>(
          `${apiBase}/repos/${remote.projectPath}/pulls/${prNumber}/files?per_page=100`,
          headers,
        ).catch(() => []),
        apiJson<Array<Record<string, unknown>>>(
          `${apiBase}/repos/${remote.projectPath}/issues/${prNumber}/comments?per_page=100`,
          headers,
        ).catch(() => []),
      ]);

      const files: GitStashFileDiff[] = filesRaw.map((f) => ({
        path: String(f.filename || ''),
        status: String(f.status || 'modified'),
        diff: String(f.patch || ''),
      }));
      const comments: GitPullRequestComment[] = commentsRaw.map((c) => ({
        id: Number(c.id),
        author: String((c.user as { login?: string } | undefined)?.login || 'unknown'),
        body: String(c.body || ''),
        createdAt: String(c.created_at || ''),
      }));

      return {
        id: Number(pr.id),
        number: Number(pr.number),
        title: String(pr.title || ''),
        body: String(pr.body || ''),
        state: pr.merged_at ? 'merged' : (String(pr.state || 'open') as 'open' | 'closed'),
        draft: Boolean(pr.draft),
        author: String((pr.user as { login?: string } | undefined)?.login || 'unknown'),
        sourceBranch: String((pr.head as { ref?: string } | undefined)?.ref || ''),
        targetBranch: String((pr.base as { ref?: string } | undefined)?.ref || ''),
        webUrl: String(pr.html_url || ''),
        createdAt: String(pr.created_at || ''),
        updatedAt: String(pr.updated_at || ''),
        mergeable: pr.mergeable === true,
        files,
        comments,
        providerKind: 'github',
      };
    }

    if (remote.providerKind === 'gitlab') {
      const apiBase = (remote.profile.apiUrl || `${remote.profile.baseUrl}/api/v4`).replace(/\/+$/, '');
      const headers: Record<string, string> = {};
      if (token) headers['PRIVATE-TOKEN'] = token;
      const encodedProject = encodeURIComponent(remote.projectPath);

      const [mr, notesRaw] = await Promise.all([
        apiJson<Record<string, unknown>>(
          `${apiBase}/projects/${encodedProject}/merge_requests/${prNumber}/changes`,
          headers,
        ),
        apiJson<Array<Record<string, unknown>>>(
          `${apiBase}/projects/${encodedProject}/merge_requests/${prNumber}/notes?per_page=100`,
          headers,
        ).catch(() => []),
      ]);

      const changes = Array.isArray(mr.changes) ? (mr.changes as Array<Record<string, unknown>>) : [];
      const files: GitStashFileDiff[] = changes.map((c) => ({
        path: String(c.new_path || c.old_path || ''),
        status: c.new_file ? 'added' : c.deleted_file ? 'deleted' : 'modified',
        diff: String(c.diff || ''),
      }));
      const comments: GitPullRequestComment[] = notesRaw
        .filter((n) => !n.system)
        .map((n) => ({
          id: Number(n.id),
          author: String((n.author as { username?: string } | undefined)?.username || 'unknown'),
          body: String(n.body || ''),
          createdAt: String(n.created_at || ''),
        }));

      return {
        id: Number(mr.id),
        number: Number(mr.iid),
        title: String(mr.title || ''),
        body: String(mr.description || ''),
        state: mr.state === 'merged' ? 'merged' : mr.state === 'opened' ? 'open' : 'closed',
        draft: Boolean(mr.draft || mr.work_in_progress),
        author: String((mr.author as { username?: string } | undefined)?.username || 'unknown'),
        sourceBranch: String(mr.source_branch || ''),
        targetBranch: String(mr.target_branch || ''),
        webUrl: String(mr.web_url || ''),
        createdAt: String(mr.created_at || ''),
        updatedAt: String(mr.updated_at || ''),
        mergeable: mr.merge_status === 'can_be_merged',
        files,
        comments,
        providerKind: 'gitlab',
      };
    }

    throw new Error(`PR/MR detail is not supported for custom provider "${remote.profile.name}".`);
  }

  public async createPullRequest(
    remote: ParsedRemoteRepo,
    opts: { title: string; body?: string; sourceBranch: string; targetBranch: string; draft?: boolean },
  ): Promise<GitPullRequestInfo> {
    const token = resolveToken(remote.profile);
    if (!token) {
      throw new Error(
        `Authentication token required for ${remote.profile.name}. Save it in Settings > Secrets under key "${remote.profile.secretKey}".`,
      );
    }

    if (remote.providerKind === 'github') {
      const apiBase = (remote.profile.apiUrl || 'https://api.github.com').replace(/\/+$/, '');
      const r = await apiJson<Record<string, unknown>>(
        `${apiBase}/repos/${remote.projectPath}/pulls`,
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        {
          method: 'POST',
          body: JSON.stringify({
            title: opts.title,
            body: opts.body || '',
            head: opts.sourceBranch,
            base: opts.targetBranch,
            draft: Boolean(opts.draft),
          }),
        },
      );
      return {
        id: Number(r.id),
        number: Number(r.number),
        title: String(r.title || ''),
        state: 'open',
        draft: Boolean(r.draft),
        author: String((r.user as { login?: string } | undefined)?.login || 'you'),
        sourceBranch: opts.sourceBranch,
        targetBranch: opts.targetBranch,
        webUrl: String(r.html_url || ''),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
        providerKind: 'github',
      };
    }

    if (remote.providerKind === 'gitlab') {
      const apiBase = (remote.profile.apiUrl || `${remote.profile.baseUrl}/api/v4`).replace(/\/+$/, '');
      const encodedProject = encodeURIComponent(remote.projectPath);
      const r = await apiJson<Record<string, unknown>>(
        `${apiBase}/projects/${encodedProject}/merge_requests`,
        {
          'PRIVATE-TOKEN': token,
          'Content-Type': 'application/json',
        },
        {
          method: 'POST',
          body: JSON.stringify({
            title: opts.draft ? `Draft: ${opts.title}` : opts.title,
            description: opts.body || '',
            source_branch: opts.sourceBranch,
            target_branch: opts.targetBranch,
          }),
        },
      );
      return {
        id: Number(r.id),
        number: Number(r.iid),
        title: String(r.title || ''),
        state: 'open',
        draft: Boolean(r.draft),
        author: String((r.author as { username?: string } | undefined)?.username || 'you'),
        sourceBranch: opts.sourceBranch,
        targetBranch: opts.targetBranch,
        webUrl: String(r.web_url || ''),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
        providerKind: 'gitlab',
      };
    }

    throw new Error(`PR/MR creation API is not available for custom provider "${remote.profile.name}".`);
  }

  public async addPullRequestComment(
    remote: ParsedRemoteRepo,
    prNumber: number,
    body: string,
  ): Promise<GitPullRequestComment> {
    const token = resolveToken(remote.profile);
    if (!token) {
      throw new Error(`Authentication token required for ${remote.profile.name}.`);
    }

    if (remote.providerKind === 'github') {
      const apiBase = (remote.profile.apiUrl || 'https://api.github.com').replace(/\/+$/, '');
      const c = await apiJson<Record<string, unknown>>(
        `${apiBase}/repos/${remote.projectPath}/issues/${prNumber}/comments`,
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        { method: 'POST', body: JSON.stringify({ body }) },
      );
      return {
        id: Number(c.id),
        author: String((c.user as { login?: string } | undefined)?.login || 'you'),
        body: String(c.body || body),
        createdAt: String(c.created_at || new Date().toISOString()),
      };
    }

    if (remote.providerKind === 'gitlab') {
      const apiBase = (remote.profile.apiUrl || `${remote.profile.baseUrl}/api/v4`).replace(/\/+$/, '');
      const encodedProject = encodeURIComponent(remote.projectPath);
      const n = await apiJson<Record<string, unknown>>(
        `${apiBase}/projects/${encodedProject}/merge_requests/${prNumber}/notes`,
        {
          'PRIVATE-TOKEN': token,
          'Content-Type': 'application/json',
        },
        { method: 'POST', body: JSON.stringify({ body }) },
      );
      return {
        id: Number(n.id),
        author: String((n.author as { username?: string } | undefined)?.username || 'you'),
        body: String(n.body || body),
        createdAt: String(n.created_at || new Date().toISOString()),
      };
    }

    throw new Error(`Commenting is not supported for custom provider "${remote.profile.name}".`);
  }

  public async mergePullRequest(
    remote: ParsedRemoteRepo,
    prNumber: number,
    method: 'merge' | 'squash' | 'rebase' = 'merge',
  ): Promise<{ ok: boolean; message: string }> {
    const token = resolveToken(remote.profile);
    if (!token) {
      throw new Error(`Authentication token required for ${remote.profile.name}.`);
    }

    if (remote.providerKind === 'github') {
      const apiBase = (remote.profile.apiUrl || 'https://api.github.com').replace(/\/+$/, '');
      const res = await apiJson<Record<string, unknown>>(
        `${apiBase}/repos/${remote.projectPath}/pulls/${prNumber}/merge`,
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        { method: 'PUT', body: JSON.stringify({ merge_method: method }) },
      );
      return { ok: Boolean(res.merged), message: String(res.message || 'Pull Request merged') };
    }

    if (remote.providerKind === 'gitlab') {
      const apiBase = (remote.profile.apiUrl || `${remote.profile.baseUrl}/api/v4`).replace(/\/+$/, '');
      const encodedProject = encodeURIComponent(remote.projectPath);
      await apiJson<Record<string, unknown>>(
        `${apiBase}/projects/${encodedProject}/merge_requests/${prNumber}/merge`,
        {
          'PRIVATE-TOKEN': token,
          'Content-Type': 'application/json',
        },
        { method: 'PUT', body: JSON.stringify({ squash: method === 'squash' }) },
      );
      return { ok: true, message: 'Merge Request merged' };
    }

    throw new Error(`Merging via API is not supported for custom provider "${remote.profile.name}".`);
  }
}
