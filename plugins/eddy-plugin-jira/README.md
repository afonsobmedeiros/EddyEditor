# Eddy Plugin — Jira Integration & AI Workflow (`jira`)

Official installable Jira plugin for **Eddy Editor**.

## Features
- **Jira Server/Data Center (REST v2 + PAT Bearer)** & **Jira Cloud (REST v3 + Basic Auth)** with automatic detection and `/mypermissions` verification
- **Encrypted PAT/API token storage** in `~/.eddy/secrets.json` (AES-256-GCM + Windows DPAPI / PBKDF2)
- **Sidebar tab (`Ctrl+Shift+J`)**, rich Issue View tabs, inline editing, transitions, comments, Git branch linking, Original Estimate & Time Tracking, and **Log Work**
- **Inbox Activity Bar Badge & Background Polling:** counts assigned tasks in configurable statuses (`badgeStatuses`, default `["Backlog", "To Do"]`), polls periodically (`pollEnabled`, `pollIntervalMinutes` 1–60, default `5`), and optionally notifies on new tasks (`notifyNewTasks`)
- **AI Workflow (`Gerar Insights` & `Desenvolver Task`):** creates untracked `.insights/<JIRA_ID>/` at the **Git repository root** (via `.git/info/exclude`, falling back to workspace root outside Git), opens the integrated terminal at the Git repository root for full monorepo context while keeping the editor's normal terminal toggle scoped to the open project folder, requires explicit human approval before enabling development, and supports customizable prompts with 15 template variables (`{{KEY}}`, `{{SUMMARY}}`, `{{INSIGHTS_DIR}}`, `{{SNAPSHOT_FILE}}`, `{{PROJECT_MD_FILES}}`, `{{EXISTING_INSIGHTS}}`, `{{TEAM_STANDARDS}}`, `{{CONTEXT_SECTION}}`, `{{BASE_BRANCH}}`, `{{BRANCH_PATTERN}}`, `{{SUGGESTED_BRANCH}}`, `{{COMMIT_PATTERN}}`, `{{TEST_COMMAND}}`, `{{PR_TEMPLATE}}`, `{{REVIEWERS}}`)
- **Full `eddy jira` CLI:** `config`, `test` (`status`), `me`, `permissions` (`perms`), `projects`, `list` (`ls`), `search`, `view` (`get`/`show`), `transitions`, `create`, `update` (`edit`), `transition` (`move`), `comment`, `worklog` (`log-work`), `assign`, `insights`, `approve-insights`, `develop`, `link-branch` (`branch`), `open` (all supporting `--json`)
- **Inter-Plugin Service & UI Slot:** exports service API (`ctx.provideService`) and Extension Slot (`jira:issue-detail`) for dependent plugins like `jira-github-bridge`

## Environment Variables (Optional Fallback)
If no encrypted token is saved in `~/.eddy/secrets.json`, the plugin checks `process.env[jira.tokenEnv]` (default `JIRA_TOKEN`), `EDDY_JIRA_TOKEN`, and `JIRA_PAT`.

## Install
- **Via UI:** Open **Settings → Plugins → + Install Plugin** and select this folder (`plugins/eddy-plugin-jira`)
- **Via CLI:** `eddy plugin install ./plugins/eddy-plugin-jira --scope global`
