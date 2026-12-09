import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import ignore, { type Ignore } from 'ignore';
import type { EddyConfig, FileEntry, FileReadResult, WsServerMessage } from '../shared/types.js';
import type { FsHandlerHooks } from './server.js';

const MAX_READ_BYTES = 8 * 1024 * 1024; // 8MB safety limit for editor reading
const MAX_RAW_ASSET_BYTES = 25 * 1024 * 1024; // 25MB limit for raw preview assets (images/media)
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
  private config: EddyConfig;
  private ig: Ignore;
  private watcher: FSWatcher | null = null;
  private broadcast: ((msg: WsServerMessage) => void) | null = null;

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.root = path.resolve(workspaceRoot);
    this.rootNormalized = process.platform === 'win32' ? this.root.toLowerCase() : this.root;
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

  public resolveSafePath(relPath = ''): string {
    const cleaned = relPath.replace(/^[/\\]+/, '');
    const resolved = path.resolve(this.root, cleaned);
    const resolvedNorm = process.platform === 'win32' ? resolved.toLowerCase() : resolved;

    if (
      resolvedNorm !== this.rootNormalized &&
      !resolvedNorm.startsWith(this.rootNormalized + path.sep)
    ) {
      throw new Error(`Access denied outside workspace: ${relPath}`);
    }
    return resolved;
  }

  private toRelPosix(absPath: string): string {
    const rel = path.relative(this.root, absPath);
    return toPosix(rel);
  }

  private isExcluded(relPosix: string, name: string, isDirectory: boolean): boolean {
    if (!relPosix) return false;
    if (!this.config.explorer.showHidden && name.startsWith('.') && name !== '.env') {
      return true;
    }
    const testPath = isDirectory ? `${relPosix}/` : relPosix;
    return this.ig.ignores(testPath) || this.ig.ignores(relPosix);
  }

  public listDirectory(relDir = ''): FileEntry[] {
    const absDir = this.resolveSafePath(relDir);
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
      throw new Error(`Directory not found: ${relDir || '.'}`);
    }

    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    const entries: FileEntry[] = [];

    for (const dirent of dirents) {
      const absChild = path.join(absDir, dirent.name);
      const relPosix = this.toRelPosix(absChild);
      const isDirectory = dirent.isDirectory();

      if (this.isExcluded(relPosix, dirent.name, isDirectory)) continue;

      let size: number | undefined;
      let mtimeMs: number | undefined;
      try {
        const st = fs.statSync(absChild);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        // Broken symlink or unreadable file
      }

      entries.push({
        name: dirent.name,
        path: relPosix,
        isDirectory,
        size,
        mtimeMs,
      });
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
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

  private startWatcher() {
    if (this.watcher) return;
    this.watcher = chokidar.watch(this.root, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
      ignored: (filePath: string) => {
        const rel = this.toRelPosix(filePath);
        if (!rel || rel === '.') return false;
        const base = path.basename(filePath);
        if (base === '.git' || base === 'node_modules' || base === 'bin' || base === 'obj') return true;
        return this.ig.ignores(rel) || this.ig.ignores(`${rel}/`);
      },
    });

    const emit = (event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir', absPath: string) => {
      const rel = this.toRelPosix(absPath);
      if (!rel || rel.startsWith('..')) return;
      this.broadcast?.({ type: 'fs:change', event, path: rel });
    };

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
            const entries = this.listDirectory(relDir);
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
              sendJson(res, 413, { error: 'Asset exceeds 25MB limit' });
              return true;
            }
            const ext = path.extname(absPath).toLowerCase();
            const mime = RAW_MIME_TYPES[ext] || 'application/octet-stream';
            const headers: Record<string, string | number> = {
              'Content-Type': mime,
              'Content-Length': stat.size,
              'Cache-Control': 'no-cache',
              'X-Content-Type-Options': 'nosniff',
            };
            if (ext === '.svg') {
              headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
            }
            res.writeHead(200, headers);
            fs.createReadStream(absPath).pipe(res);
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
}
