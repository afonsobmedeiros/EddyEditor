export type UpdateChannel = 'stable' | 'beta' | 'dev';

export interface UpdatesConfig {
  /** Automatically update on launch (never while editor is open). Default: false */
  autoUpdate: boolean;
  /** Release channel to track: 'stable', 'beta', or 'dev'. Default: 'stable' */
  channel: UpdateChannel;
  /** Periodic check interval in minutes when autoUpdate is disabled. Default: 120 (2h) */
  checkIntervalMinutes: number;
  /** Master toggle for update checks (allows complete offline opt-out). Default: true */
  checkEnabled: boolean;
}

export interface ReleaseAssetInfo {
  name: string;
  downloadUrl: string;
  size: number;
}

export interface ReleaseInfo {
  tagName: string;
  version: string;
  channel: UpdateChannel;
  name: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  prerelease: boolean;
  hasImportantChanges: boolean;
  importantHighlights: string[];
  assets: ReleaseAssetInfo[];
}

export interface PendingReleaseNotes {
  fromVersion: string;
  toVersion: string;
  channel: UpdateChannel;
}

export interface UpdateState {
  lastCheckAt: string | null;
  snoozedUntil: string | null;
  snoozedVersion: string | null;
  pendingReleaseNotes: PendingReleaseNotes | null;
}

export interface UpdateCheckResult {
  currentVersion: string;
  channel: UpdateChannel;
  updateAvailable: boolean;
  latestRelease: ReleaseInfo | null;
  snoozed: boolean;
  snoozedUntil: string | null;
  checkedAt: string;
  error?: string;
}

export interface SnapshotManifestEntry {
  relativePath: string;
  sha256: string;
  size: number;
}

export interface SnapshotManifest {
  id: string;
  version: string;
  createdAt: string;
  installDir: string;
  configPath: string | null;
  configBackedUp: boolean;
  files: SnapshotManifestEntry[];
}

export interface PrivilegeCheckResult {
  requiresElevation: boolean;
  isAlreadyElevated: boolean;
  canProceedDirectly: boolean;
  unwritableDirs: string[];
}
