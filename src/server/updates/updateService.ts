import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  EddyConfig,
  ReleaseInfo,
  UpdateChannel,
  UpdateCheckResult,
  UpdateState,
} from '../../shared/types.js';
import { fetchGitHubReleases } from './releaseClient.js';
import {
  compareSemVer,
  filterAndSortReleasesForChannel,
  getAccumulatedReleaseNotes,
} from './versionCompare.js';

const SNOOZE_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_CHECK_INTERVAL_MINUTES = 120; // 2 hours

export function getUpdateStatePath(): string {
  return path.join(os.homedir(), '.eddy', 'update-state.json');
}

export function loadUpdateState(statePath = getUpdateStatePath()): UpdateState {
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<UpdateState>;
      return {
        lastCheckAt: typeof parsed.lastCheckAt === 'string' ? parsed.lastCheckAt : null,
        snoozedUntil: typeof parsed.snoozedUntil === 'string' ? parsed.snoozedUntil : null,
        snoozedVersion: typeof parsed.snoozedVersion === 'string' ? parsed.snoozedVersion : null,
        pendingReleaseNotes: parsed.pendingReleaseNotes ?? null,
      };
    }
  } catch {
    // ignore corrupt state file
  }
  return {
    lastCheckAt: null,
    snoozedUntil: null,
    snoozedVersion: null,
    pendingReleaseNotes: null,
  };
}

export function saveUpdateState(state: UpdateState, statePath = getUpdateStatePath()): void {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

export class UpdateService {
  private config: EddyConfig;
  private currentVersion: string;
  private statePath: string;
  private cachedReleases: ReleaseInfo[] = [];
  private lastResult: UpdateCheckResult | null = null;
  private timer: NodeJS.Timeout | null = null;
  private onUpdateAvailable?: (result: UpdateCheckResult) => void;

  constructor(
    currentVersion: string,
    config: EddyConfig,
    opts?: {
      statePath?: string;
      onUpdateAvailable?: (result: UpdateCheckResult) => void;
    },
  ) {
    this.currentVersion = currentVersion;
    this.config = config;
    this.statePath = opts?.statePath || getUpdateStatePath();
    this.onUpdateAvailable = opts?.onUpdateAvailable;
  }

  public updateConfig(config: EddyConfig): void {
    this.config = config;
    this.restartPeriodicChecks();
  }

  public getChannel(): UpdateChannel {
    const ch = this.config.updates?.channel;
    return ch === 'beta' || ch === 'dev' ? ch : 'stable';
  }

  public startPeriodicChecks(): void {
    this.stopPeriodicChecks();
    if (this.config.updates?.checkEnabled === false) return;
    // Initial check on startup (non-blocking)
    void this.checkNow();
    const intervalMin = Math.max(15, this.config.updates?.checkIntervalMinutes || DEFAULT_CHECK_INTERVAL_MINUTES);
    this.timer = setInterval(() => {
      void this.checkNow();
    }, intervalMin * 60 * 1000);
    this.timer.unref?.();
  }

  public restartPeriodicChecks(): void {
    if (this.timer) {
      this.startPeriodicChecks();
    }
  }

  public stopPeriodicChecks(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public getLastCheckResult(): UpdateCheckResult | null {
    return this.lastResult;
  }

  public async checkNow(force = false): Promise<UpdateCheckResult> {
    const channel = this.getChannel();
    const state = loadUpdateState(this.statePath);
    const nowIso = new Date().toISOString();

    if (!force && this.config.updates?.checkEnabled === false) {
      return {
        currentVersion: this.currentVersion,
        channel,
        updateAvailable: false,
        latestRelease: null,
        snoozed: false,
        snoozedUntil: state.snoozedUntil,
        checkedAt: nowIso,
      };
    }

    try {
      const releases = await fetchGitHubReleases();
      this.cachedReleases = releases;
      const eligible = filterAndSortReleasesForChannel(releases, channel);
      const latest = eligible[0] || null;
      const updateAvailable = latest !== null && compareSemVer(latest.version, this.currentVersion) > 0;

      const snoozed =
        !force &&
        Boolean(state.snoozedUntil) &&
        Date.now() < Date.parse(state.snoozedUntil!) &&
        (!state.snoozedVersion || !latest || state.snoozedVersion === latest.version);

      state.lastCheckAt = nowIso;
      saveUpdateState(state, this.statePath);

      const result: UpdateCheckResult = {
        currentVersion: this.currentVersion,
        channel,
        updateAvailable,
        latestRelease: latest,
        snoozed,
        snoozedUntil: state.snoozedUntil,
        checkedAt: nowIso,
      };
      this.lastResult = result;

      if (updateAvailable && !snoozed) {
        this.onUpdateAvailable?.(result);
      }
      return result;
    } catch (err) {
      const result: UpdateCheckResult = {
        currentVersion: this.currentVersion,
        channel,
        updateAvailable: false,
        latestRelease: null,
        snoozed: false,
        snoozedUntil: state.snoozedUntil,
        checkedAt: nowIso,
        error: (err as Error).message,
      };
      this.lastResult = result;
      return result;
    }
  }

  public snooze(version?: string): UpdateState {
    const state = loadUpdateState(this.statePath);
    state.snoozedUntil = new Date(Date.now() + SNOOZE_DURATION_MS).toISOString();
    state.snoozedVersion = version || this.lastResult?.latestRelease?.version || null;
    saveUpdateState(state, this.statePath);
    if (this.lastResult) {
      this.lastResult = {
        ...this.lastResult,
        snoozed: true,
        snoozedUntil: state.snoozedUntil,
      };
    }
    return state;
  }

  public async getPendingReleaseNotes(): Promise<{
    hasPending: boolean;
    fromVersion: string | null;
    toVersion: string | null;
    releases: ReleaseInfo[];
  }> {
    const state = loadUpdateState(this.statePath);
    const pending = state.pendingReleaseNotes;
    if (!pending) {
      return { hasPending: false, fromVersion: null, toVersion: null, releases: [] };
    }
    let releases = this.cachedReleases;
    if (releases.length === 0) {
      try {
        releases = await fetchGitHubReleases();
        this.cachedReleases = releases;
      } catch {
        releases = [];
      }
    }
    const accumulated = getAccumulatedReleaseNotes(
      releases,
      pending.fromVersion,
      pending.toVersion,
      pending.channel,
    );
    return {
      hasPending: true,
      fromVersion: pending.fromVersion,
      toVersion: pending.toVersion,
      releases: accumulated,
    };
  }

  public acknowledgeReleaseNotes(): void {
    const state = loadUpdateState(this.statePath);
    state.pendingReleaseNotes = null;
    saveUpdateState(state, this.statePath);
  }
}
