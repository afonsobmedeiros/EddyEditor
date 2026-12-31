import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runCmd(bin, args, cwd, timeout = 25000) {
  const env = { ...process.env };
  // Inject GitHub CLI opt-out flags ONLY when invoking the optional `gh` binary itself
  if (bin === 'gh') {
    if (env.DO_NOT_TRACK === undefined) env.DO_NOT_TRACK = '1';
    if (env.GH_TELEMETRY === undefined) env.GH_TELEMETRY = 'false';
    if (env.GH_NO_UPDATE_NOTIFIER === undefined) env.GH_NO_UPDATE_NOTIFIER = '1';
  }
  const { stdout, stderr } = await execFileAsync(bin, args, {
    cwd,
    env,
    windowsHide: true,
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: stdout || '', stderr: stderr || '' };
}

function parseGitHubRemote(rawUrl) {
  const url = (rawUrl || '').trim();
  if (!url) return null;
  // https://github.com/owner/repo.git  or  git@github.com:owner/repo.git  or  ssh://git@host/owner/repo.git
  let m = url.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (m) return { host: m[1], owner: m[2], repo: m[3], slug: `${m[2]}/${m[3]}`, webUrl: `https://${m[1]}/${m[2]}/${m[3]}` };
  m = url.match(/^git@([^:]+):([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (m) return { host: m[1], owner: m[2], repo: m[3], slug: `${m[2]}/${m[3]}`, webUrl: `https://${m[1]}/${m[2]}/${m[3]}` };
  m = url.match(/^ssh:\/\/git@([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (m) return { host: m[1], owner: m[2], repo: m[3], slug: `${m[2]}/${m[3]}`, webUrl: `https://${m[1]}/${m[2]}/${m[3]}` };
  return null;
}

async function detectRepoInfo(cwd, cfg) {
  const override = String(cfg.githubRepo || '').trim();
  let remoteUrl = '';
  try {
    const r = await runCmd('git', ['remote', 'get-url', 'origin'], cwd, 5000);
    remoteUrl = r.stdout.trim();
  } catch {
    // no origin remote
  }
  const parsed = parseGitHubRemote(remoteUrl);
  if (override && override.includes('/')) {
    const [owner, repo] = override.split('/');
    const host = parsed?.host || 'github.com';
    return { owner, repo, host, slug: `${owner}/${repo}`, webUrl: `https://${host}/${owner}/${repo}`, remoteUrl };
  }
  return parsed ? { ...parsed, remoteUrl } : null;
}

async function detectDefaultBaseBranch(cwd, cfg) {
  const configured = String(cfg.defaultBaseBranch || '').trim();
  if (configured) return configured;
  try {
    const r = await runCmd('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], cwd, 5000);
    const ref = r.stdout.trim();
    if (ref) return ref.replace(/^refs\/remotes\/origin\//, '');
  } catch {
    // fallback
  }
  try {
    const r = await runCmd('git', ['branch', '--list', 'develop', 'main', 'master'], cwd, 5000);
    const names = r.stdout
      .split(/\r?\n/)
      .map((l) => l.replace(/^\*?\s+/, '').trim())
      .filter(Boolean);
    if (names.includes('develop')) return 'develop';
    if (names.includes('main')) return 'main';
    if (names.includes('master')) return 'master';
  } catch {
    // ignore
  }
  return 'main';
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeKeyMatcher(issueKey) {
  const key = issueKey.trim().toUpperCase();
  // Match KEY bounded by non-alphanumeric or start/end (avoids PROJ-46 matching PROJ-4600)
  return new RegExp(`(^|[^A-Z0-9])${escapeRegExp(key)}([^0-9]|$)`, 'i');
}

async function listAllGitBranches(cwd) {
  let current = '';
  try {
    const c = await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd, 5000);
    current = c.stdout.trim();
  } catch {
    return { isRepo: false, current: '', branches: [] };
  }

  try {
    const fmt = '%(refname:short)|%(refname)|%(objectname:short)|%(committerdate:relative)|%(authorname)|%(subject)';
    const r = await runCmd('git', ['for-each-ref', '--sort=-committerdate', `--format=${fmt}`, 'refs/heads', 'refs/remotes'], cwd, 10000);
    const byShortName = new Map();
    for (const line of r.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('|');
      const refShort = parts[0] || '';
      const fullRef = parts[1] || '';
      if (!refShort || refShort.endsWith('/HEAD')) continue;
      const isRemoteRef = fullRef.startsWith('refs/remotes/');
      let remoteName = '';
      let shortName = refShort;
      if (isRemoteRef) {
        const stripped = fullRef.slice('refs/remotes/'.length);
        const slashIdx = stripped.indexOf('/');
        remoteName = slashIdx > 0 ? stripped.slice(0, slashIdx) : '';
        shortName = slashIdx > 0 ? stripped.slice(slashIdx + 1) : stripped;
      } else if (fullRef.startsWith('refs/heads/')) {
        shortName = fullRef.slice('refs/heads/'.length);
      }
      if (!shortName) continue;

      const shortHash = parts[2] || '';
      const date = parts[3] || '';
      const author = parts[4] || '';
      const subject = parts.slice(5).join('|') || '';

      const key = shortName.toLowerCase();
      const existing = byShortName.get(key);
      if (!existing) {
        byShortName.set(key, {
          name: shortName,
          shortName,
          hasLocal: !isRemoteRef,
          hasRemote: isRemoteRef,
          remotes: remoteName ? [remoteName] : [],
          isRemote: isRemoteRef,
          isCurrent: !isRemoteRef && shortName.toLowerCase() === current.toLowerCase(),
          shortHash,
          date,
          author,
          subject,
        });
      } else {
        if (!isRemoteRef) {
          existing.name = shortName;
          existing.shortName = shortName;
          existing.hasLocal = true;
          existing.isRemote = false;
          existing.isCurrent = shortName.toLowerCase() === current.toLowerCase();
          // Prefer local commit metadata when local branch exists
          existing.shortHash = shortHash;
          existing.date = date;
          existing.author = author;
          existing.subject = subject;
        } else {
          existing.hasRemote = true;
          if (remoteName && !existing.remotes.includes(remoteName)) {
            existing.remotes.push(remoteName);
          }
        }
      }
    }

    // Keep current branch first, preserving recency order for the rest
    const branches = Array.from(byShortName.values()).sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return 0;
    });
    return { isRepo: true, current, branches };
  } catch {
    return { isRepo: true, current, branches: [] };
  }
}

async function findGitMergesForKeys(cwd, keys) {
  const merges = [];
  const seen = new Set();
  for (const key of keys) {
    try {
      const r = await runCmd(
        'git',
        [
          'log',
          '--branches',
          '--remotes',
          '--merges',
          '-i',
          `--grep=${key}`,
          '-n',
          '50',
          '--pretty=format:%H|%h|%cr|%an|%s',
        ],
        cwd,
        10000,
      );
      const matcher = makeKeyMatcher(key);
      for (const line of r.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('|');
        const hash = parts[0];
        const subject = parts.slice(4).join('|') || '';
        if (!hash || seen.has(hash) || !matcher.test(subject)) continue;
        // Defensive guard: never treat internal git stash commits as real merges
        if (/^(?:WIP on |On )[^:]+:\s/i.test(subject)) continue;
        seen.add(hash);
        const prMatch = subject.match(/#(\d+)/);
        merges.push({
          hash,
          shortHash: parts[1] || hash.slice(0, 7),
          date: parts[2] || '',
          author: parts[3] || '',
          subject,
          matchedKey: key,
          prNumber: prMatch ? Number(prMatch[1]) : null,
        });
      }
    } catch {
      // ignore if not a git repo or no commits
    }
  }
  return merges;
}

async function fetchGitHubPrs(cwd, repoInfo, cfg, token) {
  if (!repoInfo) return { source: 'git-only', prs: [], error: 'No GitHub remote detected.' };

  // 1. Prefer GitHub REST API if encrypted token is configured
  if (token) {
    try {
      const apiBase = String(cfg.githubApiBase || 'https://api.github.com').replace(/\/+$/, '');
      const url = `${apiBase}/repos/${encodeURIComponent(repoInfo.owner)}/${encodeURIComponent(repoInfo.repo)}/pulls?state=all&per_page=100&sort=updated&direction=desc`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'EddyEditor-JiraGitHubPlugin',
        },
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`GitHub API HTTP ${res.status}: ${txt.slice(0, 180)}`);
      }
      const list = await res.json();
      const prs = (Array.isArray(list) ? list : []).map((p) => ({
        number: p.number,
        title: p.title || '',
        body: p.body || '',
        state: p.merged_at ? 'MERGED' : String(p.state || 'open').toUpperCase(),
        isDraft: Boolean(p.draft),
        url: p.html_url || '',
        headRefName: p.head?.ref || '',
        baseRefName: p.base?.ref || '',
        author: p.user?.login || '',
        createdAt: p.created_at || '',
        updatedAt: p.updated_at || '',
        mergedAt: p.merged_at || null,
        reviewDecision: '',
      }));
      return { source: 'github-api', prs, error: null };
    } catch (err) {
      return { source: 'github-api', prs: [], error: err.message };
    }
  }

  // 2. Otherwise use locally authenticated `gh` CLI
  try {
    const fields = 'number,title,body,state,isDraft,url,headRefName,baseRefName,author,createdAt,updatedAt,mergedAt,reviewDecision';
    const r = await runCmd(
      'gh',
      ['pr', 'list', '--repo', repoInfo.slug, '--state', 'all', '--limit', '100', '--json', fields],
      cwd,
      20000,
    );
    const list = JSON.parse(r.stdout || '[]');
    const prs = (Array.isArray(list) ? list : []).map((p) => ({
      number: p.number,
      title: p.title || '',
      body: p.body || '',
      state: p.mergedAt ? 'MERGED' : String(p.state || 'OPEN').toUpperCase(),
      isDraft: Boolean(p.isDraft),
      url: p.url || '',
      headRefName: p.headRefName || '',
      baseRefName: p.baseRefName || '',
      author: p.author?.login || p.author?.name || '',
      createdAt: p.createdAt || '',
      updatedAt: p.updatedAt || '',
      mergedAt: p.mergedAt || null,
      reviewDecision: p.reviewDecision || '',
    }));
    return { source: 'gh-cli', prs, error: null };
  } catch (err) {
    return {
      source: 'git-only',
      prs: [],
      error: `GitHub PR lookup unavailable (authenticate \`gh auth login\` or save a GitHub token in plugin settings): ${err.message.split('\n')[0]}`,
    };
  }
}

function annotateResolvedReviews(reviews, prState, resolvedAuthorsSet) {
  const list = Array.isArray(reviews) ? reviews : [];
  return list.map((rv, idx) => {
    const state = String(rv.state || '').toUpperCase();
    let resolved = false;
    if (state === 'CHANGES_REQUESTED') {
      if (prState === 'MERGED') {
        resolved = true;
      } else {
        const author = String(rv.author || '').toLowerCase();
        const rvTime = rv.submittedAt ? Date.parse(rv.submittedAt) : NaN;
        const superseded = list.some((other, j) => {
          if (j === idx) return false;
          if (String(other.author || '').toLowerCase() !== author) return false;
          const otherState = String(other.state || '').toUpperCase();
          if (otherState !== 'APPROVED' && otherState !== 'DISMISSED') return false;
          const otherTime = other.submittedAt ? Date.parse(other.submittedAt) : NaN;
          if (!Number.isNaN(rvTime) && !Number.isNaN(otherTime)) {
            return otherTime >= rvTime;
          }
          return j > idx;
        });
        if (superseded || (resolvedAuthorsSet && resolvedAuthorsSet.has(author))) {
          resolved = true;
        }
      }
    }
    return { ...rv, state, resolved };
  });
}

async function fetchReviewThreadsData(cwd, repoInfo, prNumber) {
  const resolvedAuthors = new Set();
  const reviewThreads = [];
  try {
    const query = `query($owner:String!,$repo:String!,$num:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$num){reviewThreads(first:100){nodes{isResolved path line comments(first:20){nodes{author{login} body createdAt}}}}}}}`;
    const r = await runCmd(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        `query=${query}`,
        '-F',
        `owner=${repoInfo.owner}`,
        '-F',
        `repo=${repoInfo.repo}`,
        '-F',
        `num=${prNumber}`,
      ],
      cwd,
      10000,
    );
    const data = JSON.parse(r.stdout || '{}');
    const threads = data?.data?.repository?.pullRequest?.reviewThreads?.nodes || [];
    const byAuthor = new Map();
    for (const th of threads) {
      const comments = (th?.comments?.nodes || []).map((c) => ({
        author: c?.author?.login || '',
        body: c?.body || '',
        createdAt: c?.createdAt ? String(c.createdAt).slice(0, 16).replace('T', ' ') : '',
      }));
      if (comments.length > 0) {
        reviewThreads.push({
          path: th.path || '',
          line: th.line || null,
          isResolved: Boolean(th.isResolved),
          comments,
        });
      }
      const login = String(comments[0]?.author || '').toLowerCase();
      if (!login) continue;
      const prev = byAuthor.get(login) || { total: 0, resolved: 0 };
      prev.total += 1;
      if (th.isResolved) prev.resolved += 1;
      byAuthor.set(login, prev);
    }
    for (const [login, counts] of byAuthor.entries()) {
      if (counts.total > 0 && counts.resolved === counts.total) {
        resolvedAuthors.add(login);
      }
    }
  } catch {
    // optional enhancement; ignore if graphql is unavailable
  }
  return { resolvedAuthors, reviewThreads };
}

async function fetchGitHubPrDetail(cwd, repoInfo, prNumber, cfg, token) {
  if (!repoInfo) throw new Error('No GitHub repository detected for this workspace.');
  const num = Number(prNumber);
  if (!Number.isFinite(num) || num <= 0) throw new Error('Invalid PR number.');

  if (token) {
    const apiBase = String(cfg.githubApiBase || 'https://api.github.com').replace(/\/+$/, '');
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'EddyEditor-JiraGitHubPlugin',
    };
    const [prRes, filesRes, reviewsRes, diffRes] = await Promise.all([
      fetch(`${apiBase}/repos/${repoInfo.owner}/${repoInfo.repo}/pulls/${num}`, { headers }),
      fetch(`${apiBase}/repos/${repoInfo.owner}/${repoInfo.repo}/pulls/${num}/files?per_page=100`, { headers }),
      fetch(`${apiBase}/repos/${repoInfo.owner}/${repoInfo.repo}/pulls/${num}/reviews`, { headers }),
      fetch(`${apiBase}/repos/${repoInfo.owner}/${repoInfo.repo}/pulls/${num}`, {
        headers: { ...headers, Accept: 'application/vnd.github.v3.diff' },
      }),
    ]);
    if (!prRes.ok) throw new Error(`GitHub API HTTP ${prRes.status}`);
    const p = await prRes.json();
    const files = filesRes.ok ? await filesRes.json() : [];
    const reviews = reviewsRes.ok ? await reviewsRes.json() : [];
    const diff = diffRes.ok ? await diffRes.text() : '';
    const prState = p.merged_at ? 'MERGED' : String(p.state || 'OPEN').toUpperCase();
    const mappedReviews = (Array.isArray(reviews) ? reviews : []).map((rv) => ({
      author: rv.user?.login || '',
      state: rv.state || '',
      body: rv.body || '',
      submittedAt: rv.submitted_at || '',
    }));
    return {
      language: String(cfg.language || 'pt-BR'),
      number: p.number,
      title: p.title || '',
      body: p.body || '',
      state: prState,
      isDraft: Boolean(p.draft),
      url: p.html_url || '',
      headRefName: p.head?.ref || '',
      baseRefName: p.base?.ref || '',
      author: p.user?.login || '',
      createdAt: p.created_at || '',
      updatedAt: p.updated_at || '',
      mergedAt: p.merged_at || null,
      additions: p.additions ?? 0,
      deletions: p.deletions ?? 0,
      changedFiles: p.changed_files ?? files.length,
      files: (Array.isArray(files) ? files : []).map((f) => ({
        path: f.filename,
        status: f.status,
        additions: f.additions || 0,
        deletions: f.deletions || 0,
      })),
      reviews: annotateResolvedReviews(mappedReviews, prState, null),
      diff: diff.slice(0, 120_000),
    };
  }

  const fields = 'number,title,body,state,isDraft,url,headRefName,baseRefName,author,createdAt,updatedAt,mergedAt,additions,deletions,changedFiles,files,reviews,reviewDecision';
  const [viewRes, diffRes, threadsData] = await Promise.all([
    runCmd('gh', ['pr', 'view', String(num), '--repo', repoInfo.slug, '--json', fields], cwd, 20000),
    runCmd('gh', ['pr', 'diff', String(num), '--repo', repoInfo.slug], cwd, 20000).catch(() => ({ stdout: '' })),
    fetchReviewThreadsData(cwd, repoInfo, num),
  ]);
  const p = JSON.parse(viewRes.stdout || '{}');
  const prState = p.mergedAt ? 'MERGED' : String(p.state || 'OPEN').toUpperCase();
  const mappedReviews = (p.reviews || []).map((rv) => ({
    author: rv.author?.login || '',
    state: rv.state || '',
    body: rv.body || '',
    submittedAt: rv.submittedAt || '',
  }));
  return {
    language: String(cfg.language || 'pt-BR'),
    number: p.number,
    title: p.title || '',
    body: p.body || '',
    state: prState,
    isDraft: Boolean(p.isDraft),
    url: p.url || '',
    headRefName: p.headRefName || '',
    baseRefName: p.baseRefName || '',
    author: p.author?.login || '',
    createdAt: p.createdAt || '',
    updatedAt: p.updatedAt || '',
    mergedAt: p.mergedAt || null,
    reviewDecision: p.reviewDecision || '',
    additions: p.additions ?? 0,
    deletions: p.deletions ?? 0,
    changedFiles: p.changedFiles ?? (p.files?.length || 0),
    files: (p.files || []).map((f) => ({
      path: f.path,
      status: f.status || 'modified',
      additions: f.additions || 0,
      deletions: f.deletions || 0,
    })),
    reviews: annotateResolvedReviews(mappedReviews, prState, threadsData.resolvedAuthors),
    reviewThreads: threadsData.reviewThreads,
    diff: (diffRes.stdout || '').slice(0, 120_000),
  };
}

async function createGitHubPr(cwd, repoInfo, payload, cfg, token) {
  if (!repoInfo) throw new Error('No GitHub repository detected for this workspace.');
  const title = String(payload.title || '').trim();
  const body = String(payload.body || '');
  const head = String(payload.head || '').trim();
  const base = String(payload.base || '').trim() || (await detectDefaultBaseBranch(cwd, cfg));
  const draft = Boolean(payload.draft);
  if (!title) throw new Error('PR title is required.');
  if (!head) throw new Error('Head branch is required.');

  if (token) {
    const apiBase = String(cfg.githubApiBase || 'https://api.github.com').replace(/\/+$/, '');
    const res = await fetch(`${apiBase}/repos/${repoInfo.owner}/${repoInfo.repo}/pulls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'EddyEditor-JiraGitHubPlugin',
      },
      body: JSON.stringify({ title, body, head, base, draft }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `GitHub API HTTP ${res.status}`);
    return { ok: true, number: data.number, url: data.html_url, title: data.title };
  }

  const args = ['pr', 'create', '--repo', repoInfo.slug, '--title', title, '--body', body, '--base', base, '--head', head];
  if (draft) args.push('--draft');
  const r = await runCmd('gh', args, cwd, 30000);
  const url = r.stdout.trim().split(/\r?\n/).pop() || '';
  const numMatch = url.match(/\/pull\/(\d+)/);
  return { ok: true, number: numMatch ? Number(numMatch[1]) : null, url, title };
}

function matchPrToKey(pr, matcher) {
  return matcher.test(pr.headRefName || '') || matcher.test(pr.title || '') || matcher.test(pr.body || '');
}

export async function buildIssueOverview(ctx, rawKey) {
  const key = String(rawKey || '').trim().toUpperCase();
  if (!key) throw new Error('Jira issue key is required.');

  const jiraSvc = ctx.getPluginService('jira');
  if (!jiraSvc) {
    throw new Error('Required plugin "jira" is not active. Install and enable the Jira plugin first.');
  }

  const cfg = ctx.getConfig();
  const token = ctx.secrets.get('githubToken');
  const cwd = ctx.workspaceRoot;

  // Fetch Jira issue (including subtasks!) + Git branches + GitHub repo info in parallel
  const [issue, gitInfo, repoInfo, defaultBase] = await Promise.all([
    jiraSvc.getIssue(key),
    listAllGitBranches(cwd),
    detectRepoInfo(cwd, cfg),
    detectDefaultBaseBranch(cwd, cfg),
  ]);

  const subtasks = Array.isArray(issue.subtasks) ? issue.subtasks : [];
  const allKeys = [key, ...subtasks.map((s) => s.key)];

  const [merges, ghResult] = await Promise.all([
    findGitMergesForKeys(cwd, allKeys),
    fetchGitHubPrs(cwd, repoInfo, cfg, token),
  ]);

  const mainMatcher = makeKeyMatcher(key);
  const mainBranches = gitInfo.branches.filter((b) => mainMatcher.test(b.name));
  const mainPrs = ghResult.prs.filter((p) => matchPrToKey(p, mainMatcher));

  const subtaskLinks = subtasks.map((st) => {
    const stMatcher = makeKeyMatcher(st.key);
    const stBranches = gitInfo.branches.filter((b) => stMatcher.test(b.name));
    const stPrs = ghResult.prs.filter((p) => matchPrToKey(p, stMatcher));
    const stMerges = merges.filter((m) => m.matchedKey === st.key);
    const stMergedPrs = stPrs.filter((p) => p.state === 'MERGED');
    return {
      key: st.key,
      summary: st.summary,
      status: st.status || '',
      issueType: st.issueType || 'Sub-task',
      branches: stBranches,
      pendingPrs: stPrs.filter((p) => p.state === 'OPEN'),
      mergedPrs: stMergedPrs,
      mergeCount: stMerges.length > 0 ? stMerges.length : stMergedPrs.length,
    };
  });

  // Aggregate unique PRs across main task + sub-jiras
  const prByNum = new Map();
  for (const p of mainPrs) prByNum.set(p.number, { ...p, forKey: key });
  for (const st of subtaskLinks) {
    for (const p of [...st.pendingPrs, ...st.mergedPrs]) {
      if (!prByNum.has(p.number)) prByNum.set(p.number, { ...p, forKey: st.key });
    }
  }
  const allMatchedPrs = Array.from(prByNum.values());
  const pendingPrs = allMatchedPrs.filter((p) => p.state === 'OPEN');
  const mergedPrs = allMatchedPrs.filter((p) => p.state === 'MERGED');
  const closedPrs = allMatchedPrs.filter((p) => p.state === 'CLOSED');

  // Exact merge count: real Git merge commits are the source of truth; merged PRs do NOT count
  // as additional merges on top of Git merges (only fall back to mergedPrs when there are 0 Git merges,
  // e.g. squash-merged PRs or before fetching remote target branches).
  const totalMergeCount = merges.length > 0 ? merges.length : mergedPrs.length;

  const suggestedHead = mainBranches.find((b) => !b.isRemote)?.name || gitInfo.current || '';
  const createPrWebUrl =
    repoInfo && suggestedHead
      ? `${repoInfo.webUrl}/compare/${encodeURIComponent(defaultBase)}...${encodeURIComponent(suggestedHead)}?expand=1`
      : repoInfo
        ? `${repoInfo.webUrl}/pulls`
        : '';

  return {
    ok: true,
    key,
    language: String(cfg.language || 'pt-BR'),
    summary: issue.summary,
    status: issue.status?.name || '',
    issueUrl: jiraSvc.getIssueUrl ? jiraSvc.getIssueUrl(key) : '',
    isGitRepo: gitInfo.isRepo,
    currentBranch: gitInfo.current,
    defaultBaseBranch: defaultBase,
    repo: repoInfo,
    githubSource: ghResult.source,
    githubWarning: ghResult.error,
    mainBranches,
    subtaskLinks,
    pendingPrs,
    mergedPrs,
    closedPrs,
    mergeCount: totalMergeCount,
    gitMergeCount: merges.length,
    merges,
    createPrWebUrl,
  };
}

export async function activate(ctx) {
  ctx.provideService({
    getIssueOverview: (key) => buildIssueOverview(ctx, key),
  });

  ctx.registerRoute('GET', '/issue/:key/overview', async ({ params }) => {
    return buildIssueOverview(ctx, params.key);
  });

  ctx.registerRoute('GET', '/pr/:number', async ({ params }) => {
    const cfg = ctx.getConfig();
    const token = ctx.secrets.get('githubToken');
    const repoInfo = await detectRepoInfo(ctx.workspaceRoot, cfg);
    return fetchGitHubPrDetail(ctx.workspaceRoot, repoInfo, params.number, cfg, token);
  });

  ctx.registerRoute('POST', '/pr/create', async ({ body }) => {
    const cfg = ctx.getConfig();
    const token = ctx.secrets.get('githubToken');
    const repoInfo = await detectRepoInfo(ctx.workspaceRoot, cfg);
    return createGitHubPr(ctx.workspaceRoot, repoInfo, body, cfg, token);
  });

  ctx.registerRoute('POST', '/branch/checkout', async ({ body }) => {
    const branch = String(body.branch || '').trim();
    if (!branch) throw new Error('Branch name is required.');
    return ctx.host.git.checkoutBranch(branch);
  });

  ctx.registerRoute('POST', '/open-url', async ({ body }) => {
    const url = String(body.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('Valid http(s) URL is required.');
    ctx.host.openInBrowser(url);
    return { ok: true, url };
  });

  ctx.log('Jira × Git & GitHub Intelligence backend activated (dependent on plugin "jira")');
}

export function deactivate() {
  // cleanup
}
