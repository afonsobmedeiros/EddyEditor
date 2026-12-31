export type JiraInstanceType = 'auto' | 'server' | 'cloud';
export type JiraAuthType = 'pat' | 'basic';
export type JiraAiRunnerMode = 'ai-chat' | 'terminal';

export interface JiraWorkflowConfig {
  /** Runner mode: 'ai-chat' streams in Eddy AI Chat panel (Agent mode); 'terminal' runs CLI directly in integrated terminal */
  runnerMode: JiraAiRunnerMode;
  /** ID of configured AI profile from Eddy AI Chat (empty = use active AI profile) */
  aiProfileId: string;
  /** Optional CLI executable override when runnerMode === 'terminal' (e.g. 'claude', 'agy', 'gemini', 'codex') */
  cliCommand: string;
  /** Show "Gerar Insights" button on Jira issue tabs (default: true) */
  showInsightsButton?: boolean;
  /** Show "Desenvolver Task" button on Jira issue tabs (default: true) */
  showDevelopButton?: boolean;
  /** Auto-discover root & docs .md context files in workspace */
  autoDiscoverMdFiles: boolean;
  /** Extra project .md file paths (comma-separated or array) to inject as context */
  projectMdFiles: string[];
  /** Team Standards injected into the Insights & Development prompts */
  baseBranch: string;
  branchPattern: string;
  commitPattern: string;
  testCommand: string;
  prTemplate: string;
  defaultReviewers: string;
  /** Custom user prompt template for "Gerar Insights" (legacy inline fallback; prefer customInsightsPromptFile) */
  customInsightsPrompt?: string;
  /** Path to the Markdown file storing the custom Insights prompt (e.g. ~/.eddy/jira-insights-prompt.md) */
  customInsightsPromptFile?: string;
  /** Custom user prompt template for "Desenvolver Task" (legacy inline fallback; prefer customDevelopPromptFile) */
  customDevelopPrompt?: string;
  /** Path to the Markdown file storing the custom Develop prompt (e.g. ~/.eddy/jira-develop-prompt.md) */
  customDevelopPromptFile?: string;
}

export interface JiraInsightFileInfo {
  name: string;
  relativePath: string;
  size: number;
  mtimeMs: number;
}

export interface JiraInsightsState {
  issueKey: string;
  insightsDir: string;
  files: JiraInsightFileInfo[];
  /** True only when at least one insight .md file beyond 00-jira-task.md exists */
  hasInsights: boolean;
  /** Human-approval flag stored locally in .insights/<KEY>/.meta.json */
  approved: boolean;
  approvedAt?: string;
}

export interface JiraWorklog {
  id: string;
  author: JiraUser;
  comment?: string;
  started: string;
  timeSpent: string;
  timeSpentSeconds: number;
  created?: string;
  updated?: string;
}

export interface JiraAddWorklogInput {
  timeSpent: string;
  comment?: string;
  started?: string;
  adjustEstimate?: 'auto' | 'leave' | 'new';
  newEstimate?: string;
}

export interface JiraPreparedWorkflowResponse {
  ok: boolean;
  mode: 'insights' | 'develop';
  issueKey: string;
  insightsDir: string;
  snapshotFile: string;
  gitExcluded: boolean;
  projectMdFiles: string[];
  existingInsightFiles: JiraInsightFileInfo[];
  prompt: string;
  chatTitle: string;
  runnerMode: JiraAiRunnerMode;
  aiProfileId: string;
  cliCommand: string;
  terminalCommand?: string;
  /** Working directory for integrated terminal execution (Git repo root if inside Git, else workspace root) */
  terminalCwd?: string;
}

export type JiraPluginLanguage = 'pt-BR' | 'en';

export interface JiraConfig {
  /** Master kill-switch for Jira integration */
  enabled: boolean;
  /** Independent display language for the Jira plugin UI */
  language?: JiraPluginLanguage;
  /** Base URL of the Jira instance (e.g. https://jira.company.com or https://company.atlassian.net) */
  baseUrl: string;
  /** 'auto' detects Server/DC (v2) vs Cloud (v3) from URL/serverInfo */
  instanceType: JiraInstanceType;
  /** 'pat' uses Authorization: Bearer <PAT>; 'basic' uses Basic base64(email:token) */
  authType: JiraAuthType;
  /** Email or username used when authType === 'basic' */
  email: string;
  /** Optional environment variable name to resolve token from (e.g. JIRA_TOKEN) */
  tokenEnv: string;
  /** Default project key (e.g. PROJ, APP) */
  defaultProject: string;
  /** Default JQL query for the sidebar */
  defaultJql: string;
  /** Max issues loaded per query */
  maxResults: number;
  /** Prefix used when creating linked Git branches (e.g. feature/) */
  branchPrefix: string;
  /** Safety toggle: when false, blocks all write actions (create/edit/transition/comment/assign) */
  allowWriteActions: boolean;
  /** Status names counted in the Activity Bar badge & monitored for new-task notifications (default: ["Backlog", "To Do"]) */
  badgeStatuses?: string[];
  /** Status names that represent "In Progress" and remain expanded by default in the sidebar (default: ["In Progress"]) */
  inProgressStatuses?: string[];
  /** Enable periodic background polling for newly assigned tasks in badgeStatuses (default: true) */
  pollEnabled?: boolean;
  /** Background polling interval in minutes (default: 5, range 1–60) */
  pollIntervalMinutes?: number;
  /** Show a toast notification whenever a new task assigned to me arrives in badgeStatuses (default: true) */
  notifyNewTasks?: boolean;
  /** AI Insights & Autonomous Development workflow settings */
  workflow?: JiraWorkflowConfig;
}

export interface JiraInboxSnapshot {
  configured: boolean;
  count: number;
  statuses: string[];
  issues: Array<{
    key: string;
    summary: string;
    status: string;
    priority?: string;
  }>;
}

export interface JiraUser {
  id: string;
  name: string; // username (Server) or accountId (Cloud)
  displayName: string;
  emailAddress?: string;
  avatarUrl?: string;
  active?: boolean;
}

export interface JiraStatus {
  id: string;
  name: string;
  categoryKey: 'new' | 'indeterminate' | 'done' | 'undefined';
  categoryName: string;
  colorName?: string;
}

export interface JiraPriority {
  id: string;
  name: string;
  iconUrl?: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
  subtask?: boolean;
  iconUrl?: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  avatarUrl?: string;
}

export interface JiraSprint {
  id: number;
  name: string;
  state: 'active' | 'future' | 'closed' | string;
  boardId?: number;
  startDate?: string;
  endDate?: string;
  goal?: string;
}

export interface JiraBoard {
  id: number;
  name: string;
  type: 'scrum' | 'kanban' | string;
  projectKey?: string;
}

export interface JiraBoardColumn {
  name: string;
  statusIds: string[];
}

export interface JiraBoardConfiguration {
  id: number;
  name: string;
  type: string;
  columns: JiraBoardColumn[];
}

export interface JiraTransition {
  id: string;
  name: string;
  to: JiraStatus;
}

export interface JiraComment {
  id: string;
  author: JiraUser;
  body: string;
  renderedBody?: string;
  created: string;
  updated: string;
}

export interface JiraPermissionsMap {
  BROWSE_PROJECTS: boolean;
  CREATE_ISSUES: boolean;
  EDIT_ISSUES: boolean;
  TRANSITION_ISSUES: boolean;
  ADD_COMMENTS: boolean;
  ASSIGN_ISSUES: boolean;
  DELETE_ISSUES: boolean;
  WORK_ON_ISSUES: boolean;
  [key: string]: boolean;
}

export interface JiraGitCommitRef {
  shortHash: string;
  hash: string;
  subject: string;
  authorName: string;
  date: string;
}

export interface JiraGitLinkInfo {
  isRepo: boolean;
  currentBranch: string;
  matchedBranches: string[];
  connectedBranch?: string;
  commits: JiraGitCommitRef[];
  suggestedBranchName: string;
}

export interface JiraTimeTracking {
  originalEstimate?: string;
  remainingEstimate?: string;
  timeSpent?: string;
  originalEstimateSeconds?: number;
  remainingEstimateSeconds?: number;
  timeSpentSeconds?: number;
}

export interface JiraIssueSummary {
  id: string;
  key: string;
  summary: string;
  status: JiraStatus;
  priority?: JiraPriority;
  issueType?: JiraIssueType;
  assignee?: JiraUser | null;
  reporter?: JiraUser | null;
  project: JiraProject;
  sprint?: JiraSprint | null;
  storyPoints?: number | null;
  timeTracking?: JiraTimeTracking | null;
  labels: string[];
  components: string[];
  fixVersions: string[];
  created: string;
  updated: string;
  browseUrl: string;
}

export interface JiraIssueDetail extends JiraIssueSummary {
  description: string;
  renderedDescription?: string;
  comments: JiraComment[];
  worklogs?: JiraWorklog[];
  transitions: JiraTransition[];
  permissions: JiraPermissionsMap;
  git: JiraGitLinkInfo;
  parent?: {
    key: string;
    summary: string;
    status?: string;
  } | null;
  subtasks?: Array<{
    key: string;
    summary: string;
    status?: string;
  }>;
}

export interface JiraServerInfo {
  baseUrl: string;
  version: string;
  deploymentType: string;
  serverTitle: string;
  apiVersion: '2' | '3';
}

export interface JiraStatusSnapshot {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  baseUrl: string;
  instanceType: JiraInstanceType;
  authType: JiraAuthType;
  hasToken: boolean;
  tokenSource: 'vault' | 'env' | 'none';
  allowWriteActions: boolean;
  vault: {
    encrypted: boolean;
    algorithm: string;
    keyProtection: string;
    path: string;
  };
  user?: JiraUser | null;
  serverInfo?: JiraServerInfo | null;
  permissions?: JiraPermissionsMap | null;
  error?: string;
}

export interface JiraSearchResult {
  total: number;
  startAt: number;
  maxResults: number;
  jql: string;
  issues: JiraIssueSummary[];
  activeSprints: JiraSprint[];
  projects: JiraProject[];
}

export interface JiraProjectMeta {
  projectKey: string;
  issueTypes: JiraIssueType[];
  priorities: JiraPriority[];
  components: string[];
  versions: string[];
  sprints: JiraSprint[];
  permissions: JiraPermissionsMap;
}

export interface JiraCreateIssueInput {
  projectKey: string;
  issueType?: string;
  summary: string;
  description?: string;
  priority?: string;
  assignee?: string;
  storyPoints?: number | null;
  originalEstimate?: string;
  labels?: string[];
  components?: string[];
  fixVersions?: string[];
  sprintId?: number | null;
}

export interface JiraUpdateIssueInput {
  summary?: string;
  description?: string;
  priority?: string;
  assignee?: string | null;
  storyPoints?: number | null;
  originalEstimate?: string;
  remainingEstimate?: string;
  labels?: string[];
  components?: string[];
  fixVersions?: string[];
  sprintId?: number | null;
  transitionId?: string;
}
