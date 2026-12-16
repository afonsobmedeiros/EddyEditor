# Eddy Plugin — Jira × Git & GitHub Intelligence (`jira-github-bridge`)

Dependent Eddy plugin (`"dependencies": ["jira"]`) that deeply links **Jira**, **Git**, and **GitHub**.

## Capabilities
- **Inter-Plugin Dependency (`dependencies: ["jira"]`):** Automatically waits for `jira` to activate, consumes its service API (`ctx.getPluginService('jira')`), and injects directly into every Jira issue tab via Extension Slot (`jira:issue-detail`).
- **Task Branches:** Lists all local & remote branches matching the Jira issue key with 1-click checkout.
- **Sub-Jira Branches:** When a Jira task has subtasks, maps and displays the Git branches & PRs for **each Sub-Jira** individually.
- **Pending Pull Requests & Inline PR Viewer:** Lists open/draft PRs, opens a full **PR Viewer tab inside Eddy** (Markdown description, reviews, changed files, unified colored diff), opens PRs in the browser, and creates new PRs pre-filled from Jira metadata.
- **Exact Merge Counter:** Counts and lists all Git merges & merged PRs referencing the Jira key (and its Sub-Jiras).
- **CLI:** `eddy jira-gh <JIRA-KEY> [--json]`

## Configuration (`Settings → Plugins → Jira × Git & GitHub Intelligence`)
| Setting | Default | Description |
|---|---|---|
| `githubRepo` | `""` | Optional `owner/repo` override (auto-detected from `git remote origin` when blank). |
| `githubApiBase` | `"https://api.github.com"` | GitHub REST API base URL (e.g. `https://github.company.com/api/v3` for GitHub Enterprise). |
| `defaultBaseBranch` | `""` | Default target branch for new PRs (auto-detected from `origin/HEAD` when blank). |
| `githubToken` *(secret)* | — | Encrypted GitHub PAT (`repo` / `pull_requests` scopes) stored in `~/.eddy/secrets.json`. |

### Authentication Priority
1. **Encrypted `githubToken` PAT** (direct GitHub REST API).
2. **Local `gh` CLI** (`gh auth login`, with `GH_TELEMETRY=false` and `DO_NOT_TRACK=1` injected automatically).
3. **Git-only fallback:** if neither is configured, local/remote branches, Sub-Jiras, and Git merge counts still work, and **+ Create PR** opens the GitHub compare URL in your browser.

## How to Test Installation
1. Try installing `plugins/eddy-plugin-jira-github` **before** installing `jira` — Eddy will install it and display the amber badge **`Missing: jira`**.
2. Install `plugins/eddy-plugin-jira` — both **`jira`** and **`jira-github-bridge`** activate automatically in topological order.
3. Open any Jira task to see the **Git & GitHub Intelligence** card injected inside the issue view, or run `eddy jira-gh <KEY>` from the terminal.
