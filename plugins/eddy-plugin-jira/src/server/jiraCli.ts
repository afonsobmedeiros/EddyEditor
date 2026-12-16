import path from 'node:path';
import type { JiraAuthType, JiraInstanceType } from '../jiraTypes.js';
import {
  getServerBridgeContext,
  getVaultInfo,
  loadEddyConfig,
  openInBrowser,
  saveEddyConfig,
} from './runtimeBridge.js';
import {
  clearJiraTokenSecret,
  JiraApiError,
  JiraPermissionError,
  JiraService,
  normalizeBaseUrl,
  normalizeJiraConfig,
  setJiraTokenSecret,
} from './jiraService.js';
import { prepareJiraWorkflow, setInsightsApproval } from './jiraInsights.js';

interface ParsedSubArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseSubArgs(argv: string[]): ParsedSubArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      const key = arg.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function flagStr(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = flags[n];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function flagBool(flags: Record<string, string | boolean>, ...names: string[]): boolean {
  for (const n of names) {
    const v = flags[n];
    if (v === true || v === 'true' || v === '1') return true;
  }
  return false;
}

function splitCsv(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function padRight(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, Math.max(1, width - 1)) + '…';
  return text + ' '.repeat(width - text.length);
}

function printJiraHelp(): void {
  console.log(`
Eddy Jira CLI — Interact with Jira directly from the terminal (with encrypted token storage & permission checks)

Usage:
  eddy jira <action> [arguments] [options]

Configuration & Diagnostics:
  eddy jira config [--url <url>] [--type auto|server|cloud] [--auth pat|basic]
                   [--email <email>] [--project <KEY>] [--jql <jql>] [--branch-prefix <prefix>]
                   [--token <token>] [--clear-token] [--read-only | --allow-writes]
                   [--scope global|workspace]
  eddy jira test                      Test Jira connection, encrypted vault status & permissions (alias: status)
  eddy jira me                        Show authenticated Jira user profile
  eddy jira permissions [KEY] [--project|-p <KEY>] [--issue|-i <KEY>] (alias: perms)
                                      Check granted Jira permissions for your account
  eddy jira projects                  List accessible Jira projects

Reading Issues:
  eddy jira list [--mine|-m] [--open|-o] [--sprint|-s] [--project|-p <KEY>]
                 [--search|-q <text>] [--jql <jql>] [--limit|-n <n>] (alias: ls)
  eddy jira search <jql> [--limit|-n <n>]
  eddy jira view <KEY>                Show issue details, description, metadata, transitions, Git link & comments (aliases: get, show)
  eddy jira transitions <KEY>         List available workflow transitions for an issue

Actions (verified against Jira user permissions before executing):
  eddy jira create [--project|-p <KEY>] [--summary|-s <text>] [--type|-t Task] [--description|-d <text>]
                   [--priority <name>] [--assignee|-a <user>] [--points <n>]
                   [--estimate <val>] [--labels|-l a,b] [--components|-c a,b] [--fix-versions a,b]
  eddy jira update <KEY> [--summary|-s <text>] [--description|-d <text>] [--priority <name>]
                   [--assignee|-a <user|me|unassigned>] [--points <n>]
                   [--estimate <val>] [--remaining <val>] [--labels|-l a,b]
                   [--components|-c a,b] [--fix-versions a,b] [--transition <status|id>] (alias: edit)
  eddy jira transition <KEY> <status-or-id> [--to <status>]  (alias: move)
  eddy jira comment <KEY> <text> [--body|-m <text>]          Add a comment to an issue
  eddy jira worklog <KEY> [timeSpent] [--time|-t <val>] [--comment|-m "<text>"]
                    [--started <iso>] [--adjust auto|leave|new] [--new-estimate <val>] (alias: log-work)
  eddy jira assign <KEY> <user|me|unassigned> [--to <user>]  Assign an issue

Git, AI Insights & Browser:
  eddy jira insights <KEY> [--develop]        Prepare untracked .insights/<KEY>/ snapshot & AI prompt
  eddy jira approve-insights <KEY> [--revoke] Approve (or revoke) insights for "Desenvolver Task"
  eddy jira develop <KEY> [--force]           Prepare full Dev workflow (requires approved insights)
  eddy jira link-branch <KEY> [--name|-b <branch>] [--new|-c] [--from <base>] (alias: branch)
  eddy jira open <KEY>                        Open issue in your browser

Global Options:
  --json                              Output structured JSON for scripts / AI agents
  -h, --help                          Show this help
`.trim());
}

export async function runJiraCli(argv: string[]): Promise<number> {
  const action = (argv[0] || 'help').toLowerCase();
  const rest = argv.slice(1);
  const { positional, flags } = parseSubArgs(rest);
  const asJson = flagBool(flags, 'json');

  if (action === 'help' || action === '-h' || action === '--help' || flagBool(flags, 'help', 'h')) {
    printJiraHelp();
    return 0;
  }

  const workspaceRoot = path.resolve(getServerBridgeContext().workspaceRoot || process.cwd());

  try {
    if (action === 'config') {
      const scope: 'global' | 'workspace' =
        flagStr(flags, 'scope') === 'workspace' ? 'workspace' : 'global';
      const paths = getServerBridgeContext().host.getConfigPaths?.() || { global: '~/.eddy/config.json', workspace: '.eddy/config.json' };

      const jiraPatch: Record<string, unknown> = {};
      const url = flagStr(flags, 'url', 'base-url');
      if (url !== undefined) jiraPatch.baseUrl = normalizeBaseUrl(url);

      const instType = flagStr(flags, 'type', 'instance-type') as JiraInstanceType | undefined;
      if (instType === 'auto' || instType === 'server' || instType === 'cloud') {
        jiraPatch.instanceType = instType;
      }

      const authType = flagStr(flags, 'auth', 'auth-type') as JiraAuthType | undefined;
      if (authType === 'pat' || authType === 'basic') {
        jiraPatch.authType = authType;
      }

      const email = flagStr(flags, 'email');
      if (email !== undefined) jiraPatch.email = email.trim();

      const project = flagStr(flags, 'project', 'default-project');
      if (project !== undefined) jiraPatch.defaultProject = project.trim().toUpperCase();

      const jql = flagStr(flags, 'jql', 'default-jql');
      if (jql !== undefined) jiraPatch.defaultJql = jql.trim();

      const branchPrefix = flagStr(flags, 'branch-prefix');
      if (branchPrefix !== undefined) jiraPatch.branchPrefix = branchPrefix;

      if (flagBool(flags, 'read-only')) jiraPatch.allowWriteActions = false;
      if (flagBool(flags, 'allow-writes')) jiraPatch.allowWriteActions = true;

      const token = flagStr(flags, 'token');
      const clearToken = flagBool(flags, 'clear-token');
      if (clearToken) {
        clearJiraTokenSecret();
      } else if (token !== undefined) {
        setJiraTokenSecret(token);
      }

      if (Object.keys(jiraPatch).length > 0) {
        saveEddyConfig(scope, { jira: jiraPatch });
      }

      const finalCfg = loadEddyConfig();
      const finalJira = normalizeJiraConfig(finalCfg.jira);
      const vault = getVaultInfo();
      const summary = {
        ok: true,
        scope,
        configFile: scope === 'global' ? paths.global : paths.workspace,
        jira: finalJira,
        tokenStoredEncrypted: Boolean(token && !clearToken) || vault.entryCount > 0,
        vault: {
          encrypted: vault.encrypted,
          algorithm: vault.algorithm,
          keyProtection: vault.keyProtection,
          path: vault.path,
        },
      };

      if (asJson) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`[eddy jira] Configuration updated (${scope}: ${summary.configFile})`);
        console.log(`  Base URL     : ${finalJira.baseUrl || '(not set)'}`);
        console.log(`  Instance     : ${finalJira.instanceType} · Auth: ${finalJira.authType}`);
        console.log(`  Project      : ${finalJira.defaultProject || '(all)'}`);
        console.log(`  Write Actions: ${finalJira.allowWriteActions ? 'enabled' : 'read-only'}`);
        console.log(`  Secrets Vault: ${vault.path} (encrypted: ${vault.algorithm} + ${vault.keyProtection})`);
      }
      return 0;
    }

    const config = loadEddyConfig();
    const jira = new JiraService(workspaceRoot, config);

    if (action === 'test' || action === 'status') {
      const status = await jira.getStatusSnapshot(true);
      if (asJson) {
        console.log(JSON.stringify(status, null, 2));
        return status.connected ? 0 : 1;
      }
      console.log(`[eddy jira] Connection Status`);
      console.log(`  URL          : ${status.baseUrl || '(not configured)'}`);
      console.log(`  Connected    : ${status.connected ? 'YES ✓' : 'NO ✗'}`);
      console.log(`  Vault        : encrypted (${status.vault.algorithm} / ${status.vault.keyProtection})`);
      console.log(`  Token Source : ${status.tokenSource}`);
      if (status.serverInfo) {
        console.log(`  Server       : ${status.serverInfo.serverTitle} ${status.serverInfo.version} (${status.serverInfo.deploymentType})`);
      }
      if (status.user) {
        console.log(`  User         : ${status.user.displayName} (${status.user.name})`);
      }
      if (status.permissions) {
        const granted = Object.entries(status.permissions)
          .filter(([, v]) => v)
          .map(([k]) => k);
        console.log(`  Permissions  : ${granted.join(', ') || '(none)'}`);
      }
      if (status.error) {
        console.error(`  Error        : ${status.error}`);
      }
      return status.connected ? 0 : 1;
    }

    if (action === 'me') {
      const me = await jira.getMe();
      if (asJson) {
        console.log(JSON.stringify(me, null, 2));
      } else {
        console.log(`${me.displayName} (@${me.name})${me.emailAddress ? ` <${me.emailAddress}>` : ''}`);
      }
      return 0;
    }

    if (action === 'permissions' || action === 'perms') {
      const projectKey = flagStr(flags, 'project', 'p');
      const issueKey = flagStr(flags, 'issue', 'i') || positional[0];
      const perms = await jira.getPermissions({ projectKey, issueKey });
      if (asJson) {
        console.log(JSON.stringify({ projectKey, issueKey, permissions: perms }, null, 2));
      } else {
        const scopeLabel = issueKey ? `issue ${issueKey}` : projectKey ? `project ${projectKey}` : 'global/default';
        console.log(`Jira Permissions (${scopeLabel}):`);
        for (const [k, v] of Object.entries(perms)) {
          console.log(`  ${v ? '✓' : '✗'} ${k}`);
        }
      }
      return 0;
    }

    if (action === 'projects') {
      const projects = await jira.listProjects();
      if (asJson) {
        console.log(JSON.stringify(projects, null, 2));
      } else if (projects.length === 0) {
        console.log('No accessible projects found.');
      } else {
        console.log(`Projects (${projects.length}):`);
        for (const p of projects) {
          console.log(`  ${padRight(p.key, 12)} ${p.name}`);
        }
      }
      return 0;
    }

    if (action === 'list' || action === 'ls' || action === 'search') {
      const jql =
        action === 'search'
          ? positional.join(' ') || flagStr(flags, 'jql')
          : flagStr(flags, 'jql');
      const limitStr = flagStr(flags, 'limit', 'max', 'n');
      const result = await jira.searchIssues({
        jql,
        query: flagStr(flags, 'search', 'q'),
        assignedToMe: flagBool(flags, 'mine', 'm') || (!jql && !flagStr(flags, 'project', 'p') && !flagStr(flags, 'search', 'q')),
        openOnly: flagBool(flags, 'open', 'o'),
        activeSprint: flagBool(flags, 'sprint', 's'),
        projectKey: flagStr(flags, 'project', 'p'),
        maxResults: limitStr ? Number(limitStr) : undefined,
      });

      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`JQL: ${result.jql}`);
        console.log(`Showing ${result.issues.length} of ${result.total} issue(s):\n`);
        if (result.issues.length === 0) {
          console.log('  (no matching issues)');
        } else {
          for (const iss of result.issues) {
            const prio = iss.priority?.name || '-';
            const assignee = iss.assignee?.displayName || 'Unassigned';
            console.log(
              `  ${padRight(iss.key, 13)} ${padRight(`[${iss.status.name}]`, 18)} ${padRight(prio, 10)} ${padRight(iss.summary, 58)} (${assignee})`,
            );
          }
        }
      }
      return 0;
    }

    if (action === 'view' || action === 'get' || action === 'show') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira view <ISSUE-KEY>');
        return 1;
      }
      const detail = await jira.getIssue(key);
      if (asJson) {
        console.log(JSON.stringify(detail, null, 2));
      } else {
        console.log(`${detail.project.name} (${detail.project.key}) / ${detail.key}`);
        console.log(`${detail.summary}`);
        console.log('─'.repeat(72));
        console.log(`  Status       : ${detail.status.name}`);
        console.log(`  Priority     : ${detail.priority?.name || '-'}`);
        console.log(`  Type         : ${detail.issueType?.name || '-'}`);
        console.log(`  Assignee     : ${detail.assignee?.displayName || 'Unassigned'}`);
        console.log(`  Reporter     : ${detail.reporter?.displayName || '-'}`);
        if (detail.sprint) console.log(`  Sprint       : ${detail.sprint.name} (${detail.sprint.state})`);
        if (detail.storyPoints !== null && detail.storyPoints !== undefined) {
          console.log(`  Story Points : ${detail.storyPoints}`);
        }
        if (detail.timeTracking?.originalEstimate) {
          const extras: string[] = [];
          if (detail.timeTracking.remainingEstimate) extras.push(`Remaining: ${detail.timeTracking.remainingEstimate}`);
          if (detail.timeTracking.timeSpent) extras.push(`Spent: ${detail.timeTracking.timeSpent}`);
          console.log(`  Orig Estimate: ${detail.timeTracking.originalEstimate}${extras.length ? ` (${extras.join(' · ')})` : ''}`);
        }
        if (detail.labels.length > 0) console.log(`  Labels       : ${detail.labels.join(', ')}`);
        if (detail.components.length > 0) console.log(`  Components   : ${detail.components.join(', ')}`);
        if (detail.fixVersions.length > 0) console.log(`  Fix Versions : ${detail.fixVersions.join(', ')}`);
        console.log(`  URL          : ${detail.browseUrl}`);
        if (detail.git.isRepo) {
          console.log(`  Git Branch   : ${detail.git.connectedBranch || '(not linked)'}  (suggested: ${detail.git.suggestedBranchName})`);
          for (const c of detail.git.commits.slice(0, 3)) {
            console.log(`    Commit     : [${c.shortHash}] ${c.subject} (${c.date})`);
          }
        }
        console.log('\nDescription:');
        console.log(detail.description.trim() || '(no description)');
        if (detail.transitions.length > 0) {
          console.log(`\nAvailable Transitions: ${detail.transitions.map((t) => `${t.name} (${t.id})`).join(' | ')}`);
        }
        if (detail.comments.length > 0) {
          console.log(`\nComments (${detail.comments.length}):`);
          for (const cm of detail.comments.slice(-5)) {
            console.log(`  • ${cm.author.displayName} (${cm.created.slice(0, 16).replace('T', ' ')}):`);
            console.log(`    ${cm.body.trim().replace(/\r?\n/g, '\n    ')}`);
          }
        }
      }
      return 0;
    }

    if (action === 'transitions') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira transitions <ISSUE-KEY>');
        return 1;
      }
      const transitions = await jira.getTransitions(key);
      if (asJson) {
        console.log(JSON.stringify(transitions, null, 2));
      } else {
        console.log(`Available transitions for ${key.toUpperCase()}:`);
        for (const t of transitions) {
          console.log(`  ${padRight(t.id, 8)} ${padRight(t.name, 26)} → ${t.to.name}`);
        }
      }
      return 0;
    }

    if (action === 'create') {
      const projectKey = flagStr(flags, 'project', 'p') || config.jira.defaultProject;
      const summary = flagStr(flags, 'summary', 's') || positional.join(' ');
      if (!projectKey || !summary) {
        console.error('Usage: eddy jira create --project <KEY> --summary "<text>" [--type Task] [--description "..."] [--priority High]');
        return 1;
      }
      const pointsStr = flagStr(flags, 'points', 'story-points');
      const created = await jira.createIssue({
        projectKey,
        summary,
        issueType: flagStr(flags, 'type', 't') || 'Task',
        description: flagStr(flags, 'description', 'd'),
        priority: flagStr(flags, 'priority'),
        assignee: flagStr(flags, 'assignee', 'a'),
        storyPoints: pointsStr !== undefined ? Number(pointsStr) : null,
        originalEstimate: flagStr(flags, 'estimate', 'original-estimate'),
        labels: splitCsv(flagStr(flags, 'labels', 'l')),
        components: splitCsv(flagStr(flags, 'components', 'c')),
        fixVersions: splitCsv(flagStr(flags, 'fix-versions', 'versions')),
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, ...created }, null, 2));
      } else {
        console.log(`[eddy jira] Created ${created.key}: ${created.browseUrl}`);
      }
      return 0;
    }

    if (action === 'update' || action === 'edit') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira update <ISSUE-KEY> [--summary "..."] [--description "..."] [--priority High] [--assignee me] [--points 3] [--transition "In Progress"]');
        return 1;
      }
      const pointsStr = flagStr(flags, 'points', 'story-points');
      const updated = await jira.updateIssue(key, {
        summary: flagStr(flags, 'summary', 's'),
        description: flagStr(flags, 'description', 'd'),
        priority: flagStr(flags, 'priority'),
        assignee: flagStr(flags, 'assignee', 'a'),
        storyPoints: pointsStr !== undefined ? (pointsStr === '' ? null : Number(pointsStr)) : undefined,
        originalEstimate: flagStr(flags, 'estimate', 'original-estimate'),
        remainingEstimate: flagStr(flags, 'remaining', 'remaining-estimate'),
        labels: splitCsv(flagStr(flags, 'labels', 'l')),
        components: splitCsv(flagStr(flags, 'components', 'c')),
        fixVersions: splitCsv(flagStr(flags, 'fix-versions', 'versions')),
        transitionId: flagStr(flags, 'transition', 'status'),
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, issue: updated }, null, 2));
      } else {
        console.log(`[eddy jira] Updated ${updated.key} [${updated.status.name}]: ${updated.summary}`);
      }
      return 0;
    }

    if (action === 'transition' || action === 'move') {
      const key = positional[0];
      const target = positional.slice(1).join(' ') || flagStr(flags, 'to', 'status');
      if (!key || !target) {
        console.error('Usage: eddy jira transition <ISSUE-KEY> "<Status Name or ID>"');
        return 1;
      }
      const matched = await jira.transitionIssue(key, target);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, key: key.toUpperCase(), transition: matched }, null, 2));
      } else {
        console.log(`[eddy jira] Transitioned ${key.toUpperCase()} → ${matched.to.name} (${matched.name})`);
      }
      return 0;
    }

    if (action === 'comment') {
      const key = positional[0];
      const body = flagStr(flags, 'body', 'message', 'm') || positional.slice(1).join(' ');
      if (!key || !body) {
        console.error('Usage: eddy jira comment <ISSUE-KEY> "<comment text>"');
        return 1;
      }
      const cm = await jira.addComment(key, body);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, comment: cm }, null, 2));
      } else {
        console.log(`[eddy jira] Comment posted on ${key.toUpperCase()} (id: ${cm.id})`);
      }
      return 0;
    }

    if (action === 'assign') {
      const key = positional[0];
      const assignee = positional[1] || flagStr(flags, 'to', 'user');
      if (!key || !assignee) {
        console.error('Usage: eddy jira assign <ISSUE-KEY> <username|me|unassigned>');
        return 1;
      }
      await jira.assignIssue(key, assignee);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, key: key.toUpperCase(), assignee }, null, 2));
      } else {
        console.log(`[eddy jira] Assigned ${key.toUpperCase()} → ${assignee}`);
      }
      return 0;
    }

    if (action === 'worklog' || action === 'log-work') {
      const key = positional[0];
      const timeSpent = flagStr(flags, 'time', 'spent', 't') || positional[1];
      if (!key || !timeSpent) {
        console.error('Usage: eddy jira worklog <ISSUE-KEY> <timeSpent> [--comment "..."] [--adjust auto|leave|new] [--new-estimate <val>]');
        return 1;
      }
      const adjustRaw = flagStr(flags, 'adjust', 'adjust-estimate');
      const adjustEstimate =
        adjustRaw === 'auto' || adjustRaw === 'leave' || adjustRaw === 'new' ? adjustRaw : undefined;
      const wl = await jira.addWorklog(key, {
        timeSpent,
        comment: flagStr(flags, 'comment', 'm', 'message'),
        started: flagStr(flags, 'started'),
        adjustEstimate,
        newEstimate: flagStr(flags, 'new-estimate'),
      });
      if (asJson) {
        console.log(JSON.stringify({ ok: true, worklog: wl }, null, 2));
      } else {
        console.log(`[eddy jira] Logged ${wl.timeSpent} on ${key.toUpperCase()} (id: ${wl.id})`);
      }
      return 0;
    }

    if (action === 'approve-insights') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira approve-insights <ISSUE-KEY> [--revoke]');
        return 1;
      }
      const approved = !flagBool(flags, 'revoke');
      const st = setInsightsApproval(workspaceRoot, key, approved);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, ...st }, null, 2));
      } else {
        console.log(
          `[eddy jira] Insights for ${st.issueKey}: ${st.approved ? 'APPROVED ✓' : 'NOT APPROVED'}`,
        );
      }
      return 0;
    }

    if (action === 'insights' || action === 'develop') {
      const key = positional[0];
      if (!key) {
        console.error(`Usage: eddy jira ${action} <ISSUE-KEY>`);
        return 1;
      }
      const mode = action === 'develop' || flagBool(flags, 'develop') ? 'develop' : 'insights';
      const detail = await jira.getIssue(key);
      const prepared = prepareJiraWorkflow(workspaceRoot, jira.getConfig(), detail, mode, {
        allowUnapprovedDevelop: flagBool(flags, 'force'),
      });
      if (asJson) {
        console.log(JSON.stringify(prepared, null, 2));
      } else {
        console.log(`[eddy jira] Prepared ${mode} workspace for ${prepared.issueKey}`);
        console.log(`  Insights Dir   : ${prepared.insightsDir} (git excluded: ${prepared.gitExcluded ? 'yes' : 'no'})`);
        console.log(`  Task Snapshot  : ${prepared.snapshotFile}`);
        console.log(`  Project .md    : ${prepared.projectMdFiles.join(', ') || '(none found)'}`);
        console.log(`  Terminal Cmd   : ${prepared.terminalCommand}`);
      }
      return 0;
    }

    if (action === 'link-branch' || action === 'branch') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira link-branch <ISSUE-KEY> [--name <branch>] [--new]');
        return 1;
      }
      const res = await jira.linkBranch(key, {
        branchName: flagStr(flags, 'name', 'b'),
        createNew: flagBool(flags, 'new', 'c') ? true : undefined,
        startPoint: flagStr(flags, 'from', 'start'),
      });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.ok) {
        console.log(`[eddy jira] ${res.created ? 'Created & switched to' : 'Switched to'} branch: ${res.branchName}`);
      } else {
        console.error(`[eddy jira] Branch operation failed: ${res.summary || res.stderr}`);
      }
      return res.ok ? 0 : 1;
    }

    if (action === 'open') {
      const key = positional[0];
      if (!key) {
        console.error('Usage: eddy jira open <ISSUE-KEY>');
        return 1;
      }
      const base = normalizeBaseUrl(jira.getConfig().baseUrl);
      if (!base) {
        console.error('[eddy jira] Jira Base URL is not configured.');
        return 1;
      }
      const url = `${base}/browse/${encodeURIComponent(key.trim().toUpperCase())}`;
      openInBrowser(url);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, url }, null, 2));
      } else {
        console.log(`[eddy jira] Opening ${url}`);
      }
      return 0;
    }

    console.error(`[eddy jira] Unknown action: "${action}". Run "eddy jira help" to see available actions.`);
    return 1;
  } catch (err) {
    if (asJson) {
      console.error(
        JSON.stringify(
          {
            ok: false,
            code: err instanceof JiraApiError ? err.code : 'JIRA_ERROR',
            permission: err instanceof JiraPermissionError ? err.permission : undefined,
            error: (err as Error).message,
          },
          null,
          2,
        ),
      );
    } else {
      console.error(`[eddy jira] Error: ${(err as Error).message}`);
    }
    return 1;
  }
}
