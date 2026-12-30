import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import ignore, { type Ignore } from 'ignore';
import type { EddyConfig, FileEntry, FileReadResult, WsServerMessage } from '../shared/types.js';
import { findEnclosingGitRoot } from './projectDiscovery.js';
import type { FsHandlerHooks } from './server.js';

const TREE_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Common dot-prefixed folders/files treated as hidden on Windows when
 * `explorer.hideCommonDotPaths` is enabled (in addition to native Windows
 * FILE_ATTRIBUTE_HIDDEN entries and `explorer.extraHiddenPaths`).
 */
export const COMMON_DOT_HIDDEN_NAMES = new Set([
  '.venv',
  '.env',
  '.config',
  '.git',
  '.github',
  '.githooks',
  '.vscode',
  '.vs',
  '.idea',
  '.eddy',
  '.agents',
  '.insights',
  '.cache',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.svelte-kit',
  '.yarn',
  '.pnpm-store',
  '.docker',
  '.devcontainer',
  '.husky',
  '.ds_store',
  '.npm',
  '.gradle',
  '.mvn',
  '.terraform',
]);

const WIN_HIDDEN_CACHE_TTL_MS = 2000;
const winHiddenCache = new Map<string, { ts: number; names: Set<string> }>();

function parseDirHiddenOutput(output: string): Set<string> {
  const set = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const name = raw.trim();
    if (name) set.add(name.toLowerCase());
  }
  return set;
}

function getWindowsHiddenNamesAsync(absDir: string): Promise<Set<string>> {
  if (process.platform !== 'win32') return Promise.resolve(new Set());
  const key = absDir.toLowerCase();
  const cached = winHiddenCache.get(key);
  const now = Date.now();
  if (cached && now - cached.ts < WIN_HIDDEN_CACHE_TTL_MS) {
    return Promise.resolve(cached.names);
  }
  return new Promise((resolve) => {
    execFile(
      'cmd.exe',
      ['/d', '/u', '/c', 'dir', '/a:h', '/b', absDir],
      { encoding: 'utf16le', windowsHide: true, timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        // `dir /a:h /b` exits with code 1 when no hidden files exist in the folder
        const names = !err && stdout ? parseDirHiddenOutput(stdout) : new Set<string>();
        winHiddenCache.set(key, { ts: Date.now(), names });
        if (winHiddenCache.size > 500) winHiddenCache.clear();
        resolve(names);
      },
    );
  });
}

function getWindowsHiddenNamesSync(absDir: string): Set<string> {
  if (process.platform !== 'win32') return new Set();
  const key = absDir.toLowerCase();
  const cached = winHiddenCache.get(key);
  const now = Date.now();
  if (cached && now - cached.ts < WIN_HIDDEN_CACHE_TTL_MS) {
    return cached.names;
  }
  try {
    const stdout = execFileSync(
      'cmd.exe',
      ['/d', '/u', '/c', 'dir', '/a:h', '/b', absDir],
      { encoding: 'utf16le', windowsHide: true, timeout: 3000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const names = stdout ? parseDirHiddenOutput(stdout) : new Set<string>();
    winHiddenCache.set(key, { ts: Date.now(), names });
    if (winHiddenCache.size > 500) winHiddenCache.clear();
    return names;
  } catch {
    const empty = new Set<string>();
    winHiddenCache.set(key, { ts: Date.now(), names: empty });
    return empty;
  }
}

const WATCHER_IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'bin',
  'obj',
  'packages',
  '.vs',
  '.idea',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'TestResults',
  '.next',
  '.nuxt',
  'coverage',
  '.gradle',
  'vendor',
]);

const MAX_READ_BYTES = 8 * 1024 * 1024; // 8MB safety limit for editor reading
const MAX_RAW_ASSET_BYTES = 500 * 1024 * 1024; // 500MB limit for raw preview assets (images/video streaming)
const MAX_SEARCH_FILE_BYTES = 1 * 1024 * 1024; // 1MB per file during global search
const MAX_QUICK_OPEN_FILES = 6000;

const RAW_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join('/');
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8000);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export class FsService {
  private readonly root: string;
  private readonly rootNormalized: string;
  private readonly gitRootNormalized: string | null;
  private readonly watchRoots: string[];
  private config: EddyConfig;
  private ig: Ignore;
  private watcher: FSWatcher | null = null;
  private nativeWatchers: fs.FSWatcher[] = [];
  private broadcast: ((msg: WsServerMessage) => void) | null = null;
  private pendingEvents = new Map<string, 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'>();
  private flushEventsTimer: NodeJS.Timeout | null = null;
  private externalFiles = new Set<string>();

  constructor(workspaceRoot: string, config: EddyConfig, watchRoots?: string[]) {
    this.root = path.resolve(workspaceRoot);
    this.rootNormalized = process.platform === 'win32' ? this.root.toLowerCase() : this.root;
    const gitRoot = findEnclosingGitRoot(this.root);
    this.gitRootNormalized = gitRoot
      ? process.platform === 'win32'
        ? path.resolve(gitRoot).toLowerCase()
        : path.resolve(gitRoot)
      : null;
    this.watchRoots =
      watchRoots && watchRoots.length > 0
        ? watchRoots.map((d) => path.resolve(d)).filter((d) => fs.existsSync(d))
        : [this.root];
    this.config = config;
    this.ig = this.buildIgnore();
  }

  public attachBroadcast(broadcast: (msg: WsServerMessage) => void) {
    this.broadcast = broadcast;
    this.startWatcher();
  }

  public updateConfig(config: EddyConfig) {
    this.config = config;
    this.ig = this.buildIgnore();
  }

  private buildIgnore(): Ignore {
    const ig = ignore();
    if (this.config.explorer.excludePatterns?.length) {
      ig.add(this.config.explorer.excludePatterns);
    }
    if (this.config.explorer.respectGitignore) {
      // Walk upward to enclosing Git root so monorepo subdirectories inherit parent .gitignore rules!
      const gitignoreChain: string[] = [];
      let cur = this.root;
      for (let depth = 0; depth < 8; depth++) {
        const candidate = path.join(cur, '.gitignore');
        if (fs.existsSync(candidate)) {
          gitignoreChain.unshift(candidate);
        }
        if (fs.existsSync(path.join(cur, '.git'))) break;
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }

      for (const giPath of gitignoreChain) {
        try {
          const content = fs.readFileSync(giPath, 'utf8');
          ig.add(content);
        } catch {
          // Ignore unreadable .gitignore
        }
      }
    }
    return ig;
  }

  public allowExternalFile(absPath: string): string {
    const resolved = path.resolve(absPath);
    const norm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    this.externalFiles.add(norm);
    return `ext:${resolved}`;
  }

  private isAllowedEddyPromptFile(resolved: string): boolean {
    const eddyDir = path.resolve(os.homedir(), '.eddy');
    const eddyNorm = process.platform === 'win32' ? eddyDir.toLowerCase() : eddyDir;
    const resNorm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!resNorm.startsWith(eddyNorm + path.sep)) return false;
    const base = path.basename(resNorm);
    return base.endsWith('-prompt.md') || base === 'rules.md';
  }

  public resolveSafePath(relPath = ''): string {
    if (relPath.startsWith('ext:')) {
      const rawAbs = relPath.slice(4);
      const resolved = path.resolve(rawAbs);
      const norm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (!this.externalFiles.has(norm) && !this.isAllowedEddyPromptFile(resolved)) {
        throw new Error(`External file not authorized: ${rawAbs}`);
      }
      return resolved;
    }

    const cleaned = relPath.replace(/^[/\\]+/, '');
    const resolved = path.resolve(this.root, cleaned);
    const resolvedNorm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;

    const inWorkspace =
      resolvedNorm === this.rootNormalized ||
      resolvedNorm.startsWith(this.rootNormalized + path.sep);
    const inGitRepo =
      this.gitRootNormalized !== null &&
      (resolvedNorm === this.gitRootNormalized ||
        resolvedNorm.startsWith(this.gitRootNormalized + path.sep));

    if (!inWorkspace && !inGitRepo) {
      if (this.externalFiles.has(resolvedNorm)) {
        return resolved;
      }
      throw new Error(`Access denied outside workspace: ${relPath}`);
    }
    return resolved;
  }

  private toRelPosix(absPath: string): string {
    const rel = path.relative(this.root, absPath);
    return toPosix(rel);
  }

  private matchesExtraHiddenPath(relPosix: string, name: string): boolean {
    const extras = this.config.explorer.extraHiddenPaths;
    if (!extras || extras.length === 0) return false;
    const isWin = process.platform === 'win32';
    const relCmp = isWin ? relPosix.toLowerCase() : relPosix;
    const nameCmp = isWin ? name.toLowerCase() : name;
    for (const raw of extras) {
      const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!cleaned) continue;
      const pattern = isWin ? cleaned.toLowerCase() : cleaned;
      if (pattern.includes('/')) {
        if (relCmp === pattern || relCmp.startsWith(`${pattern}/`)) return true;
      } else if (nameCmp === pattern || relCmp === pattern) {
        return true;
      }
    }
    return false;
  }

  private isEntryHidden(relPosix: string, name: string, winHiddenNames?: Set<string>): boolean {
    if (!relPosix) return false;
    if (this.matchesExtraHiddenPath(relPosix, name)) return true;

    if (process.platform === 'win32') {
      if (winHiddenNames?.has(name.toLowerCase())) return true;
      if (
        this.config.explorer.hideCommonDotPaths !== false &&
        name.startsWith('.') &&
        COMMON_DOT_HIDDEN_NAMES.has(name.toLowerCase())
      ) {
        return true;
      }
      return false;
    }

    // Linux / macOS: standard dot-prefix hidden convention (plus extraHiddenPaths checked above)
    return name.startsWith('.');
  }

  private isExcluded(relPosix: string, name: string, isDirectory: boolean, isHidden?: boolean): boolean {
    if (!relPosix) return false;
    const hidden = isHidden ?? this.isEntryHidden(relPosix, name);
    if (!this.config.explorer.showHidden && hidden) {
      return true;
    }
    if (isDirectory) {
      return this.ig.ignores(`${relPosix}/`) || this.ig.ignores(relPosix);
    }
    return this.ig.ignores(relPosix);
  }

  public async listDirectoryAsync(relDir = ''): Promise<FileEntry[]> {
    const absDir = this.resolveSafePath(relDir);
    let dirents: fs.Dirent[];
    try {
      dirents = await fsp.readdir(absDir, { withFileTypes: true });
    } catch {
      throw new Error(`Directory not found: ${relDir || '.'}`);
    }

    const winHiddenNames = await getWindowsHiddenNamesAsync(absDir);
    const prefix = relDir ? `${relDir.replace(/^[/\\]+|[/\\]+$/g, '').replace(/\\/g, '/')}/` : '';
    const entries: FileEntry[] = [];

    for (const dirent of dirents) {
      let isDirectory = dirent.isDirectory();
      if (!isDirectory && dirent.isSymbolicLink()) {
        try {
          isDirectory = (await fsp.stat(path.join(absDir, dirent.name))).isDirectory();
        } catch {
          // broken symlink
        }
      }
      const relPosix = `${prefix}${dirent.name}`;
      const isHidden = this.isEntryHidden(relPosix, dirent.name, winHiddenNames);
      if (this.isExcluded(relPosix, dirent.name, isDirectory, isHidden)) continue;

      entries.push({
        name: dirent.name,
        path: relPosix,
        isDirectory,
        ...(isHidden ? { isHidden: true } : {}),
      });
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return TREE_COLLATOR.compare(a.name, b.name);
    });

    return entries;
  }

  public listDirectory(relDir = ''): FileEntry[] {
    const absDir = this.resolveSafePath(relDir);
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
      throw new Error(`Directory not found: ${relDir || '.'}`);
    }

    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    const winHiddenNames = getWindowsHiddenNamesSync(absDir);
    const prefix = relDir ? `${relDir.replace(/^[/\\]+|[/\\]+$/g, '').replace(/\\/g, '/')}/` : '';
    const entries: FileEntry[] = [];

    for (const dirent of dirents) {
      const relPosix = `${prefix}${dirent.name}`;
      const isDirectory = dirent.isDirectory();
      const isHidden = this.isEntryHidden(relPosix, dirent.name, winHiddenNames);

      if (this.isExcluded(relPosix, dirent.name, isDirectory, isHidden)) continue;

      entries.push({
        name: dirent.name,
        path: relPosix,
        isDirectory,
        ...(isHidden ? { isHidden: true } : {}),
      });
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return TREE_COLLATOR.compare(a.name, b.name);
    });

    return entries;
  }

  public listAllFiles(limit = MAX_QUICK_OPEN_FILES): string[] {
    const results: string[] = [];
    const walk = (absDir: string) => {
      if (results.length >= limit) return;
      let dirents: fs.Dirent[];
      try {
        dirents = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const dirent of dirents) {
        if (results.length >= limit) return;
        const absChild = path.join(absDir, dirent.name);
        const relPosix = this.toRelPosix(absChild);
        const isDir = dirent.isDirectory();
        if (this.isExcluded(relPosix, dirent.name, isDir)) continue;

        if (isDir) {
          walk(absChild);
        } else if (dirent.isFile()) {
          results.push(relPosix);
        }
      }
    };

    walk(this.root);
    return results;
  }

  public readFile(relPath: string): FileReadResult {
    const absPath = this.resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`File not found: ${relPath}`);
    }
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      throw new Error(`Path is a directory: ${relPath}`);
    }
    if (stat.size > MAX_READ_BYTES) {
      throw new Error(`File exceeds 8MB reading limit (${(stat.size / (1024 * 1024)).toFixed(1)}MB)`);
    }

    const buf = fs.readFileSync(absPath);
    const binary = isBinaryBuffer(buf);
    return {
      path: this.toRelPosix(absPath),
      content: binary ? '' : buf.toString('utf8'),
      encoding: binary ? 'binary' : 'utf8',
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      isBinary: binary,
    };
  }

  public writeFile(relPath: string, content: string): { path: string; size: number; mtimeMs: number } {
    const absPath = this.resolveSafePath(relPath);
    const parentDir = path.dirname(absPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    fs.writeFileSync(absPath, content, 'utf8');
    const stat = fs.statSync(absPath);
    return {
      path: this.toRelPosix(absPath),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  }

  public createEntry(relPath: string, type: 'file' | 'dir', content = ''): FileEntry {
    const absPath = this.resolveSafePath(relPath);
    if (fs.existsSync(absPath)) {
      throw new Error(`Already exists: ${relPath}`);
    }

    if (type === 'dir') {
      fs.mkdirSync(absPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }

    const stat = fs.statSync(absPath);
    return {
      name: path.basename(absPath),
      path: this.toRelPosix(absPath),
      isDirectory: type === 'dir',
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  }

  public renameEntry(oldRelPath: string, newRelPath: string): { oldPath: string; newPath: string } {
    const absOld = this.resolveSafePath(oldRelPath);
    const absNew = this.resolveSafePath(newRelPath);
    if (!fs.existsSync(absOld)) {
      throw new Error(`Source does not exist: ${oldRelPath}`);
    }
    if (fs.existsSync(absNew)) {
      throw new Error(`Target already exists: ${newRelPath}`);
    }
    fs.mkdirSync(path.dirname(absNew), { recursive: true });
    fs.renameSync(absOld, absNew);
    return {
      oldPath: this.toRelPosix(absOld),
      newPath: this.toRelPosix(absNew),
    };
  }

  public deleteEntry(relPath: string): { path: string } {
    const absPath = this.resolveSafePath(relPath);
    if (absPath === this.root) {
      throw new Error('Cannot delete workspace root');
    }
    if (!fs.existsSync(absPath)) {
      throw new Error(`Path does not exist: ${relPath}`);
    }
    fs.rmSync(absPath, { recursive: true, force: true });
    return { path: this.toRelPosix(absPath) };
  }

  public searchWorkspace(query: string, opts: { caseSensitive?: boolean; regex?: boolean; maxMatches?: number } = {}) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const maxMatches = opts.maxMatches ?? 250;
    const flags = opts.caseSensitive ? 'g' : 'gi';
    let matcher: RegExp;
    try {
      const pattern = opts.regex ? trimmed : trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matcher = new RegExp(pattern, flags);
    } catch (err) {
      throw new Error(`Invalid regex: ${(err as Error).message}`);
    }

    const files = this.listAllFiles(3000);
    const results: Array<{ path: string; line: number; column: number; preview: string }> = [];

    for (const rel of files) {
      if (results.length >= maxMatches) break;
      const abs = this.resolveSafePath(rel);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(abs);
      } catch {
        continue;
      }
      if (stat.size > MAX_SEARCH_FILE_BYTES) continue;

      let buf: Buffer;
      try {
        buf = fs.readFileSync(abs);
      } catch {
        continue;
      }
      if (isBinaryBuffer(buf)) continue;

      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (results.length >= maxMatches) break;
        const lineText = lines[i];
        matcher.lastIndex = 0;
        const match = matcher.exec(lineText);
        if (match) {
          results.push({
            path: rel,
            line: i + 1,
            column: match.index + 1,
            preview: lineText.trim().slice(0, 200),
          });
        }
      }
    }

    return results;
  }

  private isIgnoredPathFast(absPath: string): boolean {
    const rel = this.toRelPosix(absPath);
    if (!rel || rel === '.' || rel.startsWith('..')) return true;
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      if (WATCHER_IGNORED_SEGMENTS.has(parts[i])) return true;
    }
    return this.ig.ignores(rel) || this.ig.ignores(`${rel}/`);
  }

  private startWatcher() {
    if (this.watcher || this.nativeWatchers.length > 0) return;
    const targets = this.watchRoots.length > 0 ? this.watchRoots : [this.root];

    const flushPending = () => {
      this.flushEventsTimer = null;
      if (this.pendingEvents.size === 0) return;
      const batch = Array.from(this.pendingEvents.entries());
      this.pendingEvents.clear();
      // Cap burst broadcasts to avoid overwhelming WebSocket clients during mass builds/checkouts
      const slice = batch.slice(0, 40);
      for (const [rel, event] of slice) {
        this.broadcast?.({ type: 'fs:change', event, path: rel });
      }
    };

    const emit = (event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir', absPath: string) => {
      const rel = this.toRelPosix(absPath);
      if (!rel || rel.startsWith('..')) return;
      const prev = this.pendingEvents.get(rel);
      // On Windows, creating a file emits 'rename' (add) immediately followed by 'change' — keep 'add'!
      if (event === 'change' && (prev === 'add' || prev === 'addDir')) return;
      this.pendingEvents.set(rel, event);
      if (!this.flushEventsTimer) {
        this.flushEventsTimer = setTimeout(flushPending, 120);
        this.flushEventsTimer.unref?.();
      }
    };

    // On Windows & macOS, native recursive fs.watch uses 1 kernel handle per root with ZERO startup crawl!
    if (process.platform === 'win32' || process.platform === 'darwin') {
      for (const target of targets) {
        try {
          const w = fs.watch(target, { recursive: true }, (eventType, filename) => {
            if (!filename) return;
            const absPath = path.join(target, String(filename));
            if (this.isIgnoredPathFast(absPath)) return;
            if (eventType === 'rename') {
              try {
                const st = fs.statSync(absPath);
                emit(st.isDirectory() ? 'addDir' : 'add', absPath);
              } catch {
                emit('unlink', absPath);
              }
            } else {
              emit('change', absPath);
            }
          });
          w.on('error', () => {
            // ignore transient EPERM/EBUSY on Windows folder deletions
          });
          this.nativeWatchers.push(w);
        } catch {
          // ignore unwatchable target
        }
      }
      return;
    }

    this.watcher = chokidar.watch(targets, {
      ignoreInitial: true,
      depth: 6,
      ignored: (filePath: string) => {
        const base = path.basename(filePath);
        if (WATCHER_IGNORED_SEGMENTS.has(base)) return true;
        return this.isIgnoredPathFast(filePath);
      },
    });

    this.watcher
      .on('add', (p) => emit('add', p))
      .on('addDir', (p) => emit('addDir', p))
      .on('change', (p) => emit('change', p))
      .on('unlink', (p) => emit('unlink', p))
      .on('unlinkDir', (p) => emit('unlinkDir', p))
      .on('error', (err) => {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'ENOENT') return;
        console.warn('[eddy] File watcher warning:', err);
      });
  }

  public async close() {
    if (this.flushEventsTimer) {
      clearTimeout(this.flushEventsTimer);
      this.flushEventsTimer = null;
    }
    this.pendingEvents.clear();
    for (const w of this.nativeWatchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.nativeWatchers = [];
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  public revealInFileManager(relPath = ''): { path: string; folder: string } {
    const absPath = this.resolveSafePath(relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Path not found: ${relPath}`);
    }
    const stat = fs.statSync(absPath);
    const isDir = stat.isDirectory();
    const folder = isDir ? absPath : path.dirname(absPath);

    if (process.platform === 'win32') {
      const child = isDir
        ? spawn('explorer.exe', [`"${absPath}"`], {
            detached: true,
            stdio: 'ignore',
            windowsVerbatimArguments: true,
          })
        : spawn('explorer.exe', [`/select,"${absPath}"`], {
            detached: true,
            stdio: 'ignore',
            windowsVerbatimArguments: true,
          });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', isDir ? [absPath] : ['-R', absPath], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else {
      const child = spawn('xdg-open', [folder], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }

    return { path: this.toRelPosix(absPath), folder };
  }

  public toServerHooks(): FsHandlerHooks {
    return {
      onConfigChanged: (config) => this.updateConfig(config),
      close: () => this.close(),
      handleRequest: async (req, res, url, readBody) => {
        const pathname = url.pathname;
        if (!pathname.startsWith('/api/fs/')) return false;

        try {
          if (pathname === '/api/fs/tree' && req.method === 'GET') {
            const relDir = url.searchParams.get('path') || '';
            const entries = await this.listDirectoryAsync(relDir);
            sendJson(res, 200, { path: relDir, entries });
            return true;
          }

          if (pathname === '/api/fs/files' && req.method === 'GET') {
            const files = this.listAllFiles();
            sendJson(res, 200, { files });
            return true;
          }

          if (pathname === '/api/fs/file' && req.method === 'GET') {
            const relPath = url.searchParams.get('path');
            if (!relPath) {
              sendJson(res, 400, { error: 'Missing query parameter: path' });
              return true;
            }
            const file = this.readFile(relPath);
            sendJson(res, 200, file);
            return true;
          }

          if (pathname === '/api/fs/raw' && req.method === 'GET') {
            const relPath = url.searchParams.get('path');
            if (!relPath) {
              sendJson(res, 400, { error: 'Missing query parameter: path' });
              return true;
            }
            const absPath = this.resolveSafePath(relPath);
            if (!fs.existsSync(absPath)) {
              sendJson(res, 404, { error: `File not found: ${relPath}` });
              return true;
            }
            const stat = fs.statSync(absPath);
            if (!stat.isFile()) {
              sendJson(res, 400, { error: `Not a file: ${relPath}` });
              return true;
            }
            if (stat.size > MAX_RAW_ASSET_BYTES) {
              sendJson(res, 413, { error: 'Asset exceeds 500MB limit' });
              return true;
            }
            const ext = path.extname(absPath).toLowerCase();
            const mime = RAW_MIME_TYPES[ext] || 'application/octet-stream';
            const rangeHeader = req.headers.range;
            const baseHeaders: Record<string, string | number> = {
              'Content-Type': mime,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-cache',
              'X-Content-Type-Options': 'nosniff',
            };
            if (ext === '.svg') {
              baseHeaders['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
            }
            if (rangeHeader && stat.size > 0) {
              const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
              if (match) {
                const start = match[1] ? parseInt(match[1], 10) : 0;
                const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
                if (start >= 0 && start <= end && end < stat.size) {
                  res.writeHead(206, {
                    ...baseHeaders,
                    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                    'Content-Length': end - start + 1,
                  });
                  fs.createReadStream(absPath, { start, end }).pipe(res);
                  return true;
                }
              }
            }
            res.writeHead(200, {
              ...baseHeaders,
              'Content-Length': stat.size,
            });
            fs.createReadStream(absPath).pipe(res);
            return true;
          }

          if (pathname === '/api/fs/open-external' && req.method === 'POST') {
            const body = await readBody();
            const absPath = typeof body.path === 'string' ? body.path.trim() : '';
            if (!absPath) {
              sendJson(res, 400, { error: 'Missing "path"' });
              return true;
            }
            const resolved = path.resolve(absPath);
            if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
              sendJson(res, 404, { error: `File not found: ${absPath}` });
              return true;
            }
            const extKey = this.allowExternalFile(resolved);
            sendJson(res, 200, { path: extKey, name: path.basename(resolved), absPath: resolved });
            return true;
          }

          if (pathname === '/api/fs/browse-file' && req.method === 'POST') {
            const chosen = await this.pickExternalFileDialog();
            if (!chosen) {
              sendJson(res, 200, { path: null });
              return true;
            }
            const resolved = path.resolve(chosen);
            if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
              sendJson(res, 200, { path: null });
              return true;
            }
            const extKey = this.allowExternalFile(resolved);
            sendJson(res, 200, { path: extKey, name: path.basename(resolved), absPath: resolved });
            return true;
          }

          if (pathname === '/api/fs/file' && req.method === 'PUT') {
            const body = await readBody();
            if (typeof body.path !== 'string' || typeof body.content !== 'string') {
              sendJson(res, 400, { error: 'Body must contain string "path" and "content"' });
              return true;
            }
            const saved = this.writeFile(body.path, body.content);
            sendJson(res, 200, saved);
            return true;
          }

          if (pathname === '/api/fs/create' && req.method === 'POST') {
            const body = await readBody();
            if (typeof body.path !== 'string' || (body.type !== 'file' && body.type !== 'dir')) {
              sendJson(res, 400, { error: 'Body must contain "path" and "type" ("file" | "dir")' });
              return true;
            }
            const entry = this.createEntry(
              body.path,
              body.type,
              typeof body.content === 'string' ? body.content : '',
            );
            sendJson(res, 201, entry);
            return true;
          }

          if (pathname === '/api/fs/rename' && req.method === 'POST') {
            const body = await readBody();
            if (typeof body.oldPath !== 'string' || typeof body.newPath !== 'string') {
              sendJson(res, 400, { error: 'Body must contain "oldPath" and "newPath"' });
              return true;
            }
            const renamed = this.renameEntry(body.oldPath, body.newPath);
            sendJson(res, 200, renamed);
            return true;
          }

          if (pathname === '/api/fs/delete' && req.method === 'DELETE') {
            const relPath = url.searchParams.get('path');
            if (!relPath) {
              sendJson(res, 400, { error: 'Missing query parameter: path' });
              return true;
            }
            const deleted = this.deleteEntry(relPath);
            sendJson(res, 200, deleted);
            return true;
          }

          if (pathname === '/api/fs/search' && req.method === 'GET') {
            const q = url.searchParams.get('q') || '';
            const caseSensitive = url.searchParams.get('caseSensitive') === 'true';
            const regex = url.searchParams.get('regex') === 'true';
            const matches = this.searchWorkspace(q, { caseSensitive, regex });
            sendJson(res, 200, { query: q, matches });
            return true;
          }

          if (pathname === '/api/fs/reveal' && req.method === 'POST') {
            const body = await readBody();
            const relPath = typeof body.path === 'string' ? body.path : '';
            const result = this.revealInFileManager(relPath);
            sendJson(res, 200, result);
            return true;
          }

          return false;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const status = message.includes('Access denied')
            ? 403
            : message.includes('not found') || message.includes('does not exist')
              ? 404
              : 400;
          sendJson(res, status, { error: message });
          return true;
        }
      },
    };
  }

  private pickExternalFileDialog(): Promise<string | null> {
    return new Promise((resolve) => {
      let cmd = '';
      let args: string[] = [];
      if (process.platform === 'win32') {
        cmd = 'powershell.exe';
        args = [
          '-NoProfile',
          '-STA',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.OpenFileDialog; $f.Title = 'Open File in Eddy'; $f.Filter = 'All files (*.*)|*.*'; if ($f.ShowDialog() -eq 'OK') { [Console]::Out.Write($f.FileName) }",
        ];
      } else if (process.platform === 'darwin') {
        cmd = 'osascript';
        args = ['-e', 'POSIX path of (choose file with prompt "Open File in Eddy")'];
      } else {
        cmd = 'zenity';
        args = ['--file-selection', '--title=Open File in Eddy'];
      }
      try {
        const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
        });
        child.on('error', () => resolve(null));
        child.on('close', (code) => {
          const picked = out.trim();
          resolve(code === 0 && picked ? picked : null);
        });
      } catch {
        resolve(null);
      }
    });
  }
}
