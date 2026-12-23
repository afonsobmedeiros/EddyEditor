import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import type { AiToolKind, EddyConfig } from '../../shared/types.js';
import {
  getDocumentationContent,
  listDocumentationSections,
  searchDocumentations,
} from '../docsService.js';
import { GitService } from '../git/gitService.js';
import { getChatSecretEnvMap, redactChatSecrets } from './secrets.js';

export interface AgentToolSchema {
  name: string;
  description: string;
  kind: AiToolKind;
  requiresApprovalByDefault: boolean;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export interface ToolPreviewInfo {
  title: string;
  kind: AiToolKind;
  filePath?: string;
  diff?: string;
  requiresApproval: boolean;
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
  filePath?: string;
  diff?: string;
  undoId?: string;
}

interface UndoEntry {
  id: string;
  relPath: string;
  absPath: string;
  existedBefore: boolean;
  previousContent: string;
  createdAt: number;
}

export const AGENT_TOOL_SCHEMAS: AgentToolSchema[] = [
  {
    name: 'list_dir',
    description: 'List files and subdirectories inside a workspace directory (respects .gitignore).',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path from workspace root (empty or "." for root).' },
        maxEntries: { type: 'number', description: 'Maximum entries to return (default 120).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file inside the workspace with 1-based line numbers.',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path of the file to read.' },
        startLine: { type: 'number', description: 'Optional 1-based start line (inclusive).' },
        endLine: { type: 'number', description: 'Optional 1-based end line (inclusive).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_workspace',
    description: 'Search text or regex across workspace files (respects .gitignore). Returns matching file paths, line numbers, and line text.',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regular expression pattern to search for.' },
        regex: { type: 'boolean', description: 'Treat query as regular expression (default false).' },
        caseSensitive: { type: 'boolean', description: 'Case-sensitive search (default false).' },
        maxResults: { type: 'number', description: 'Maximum matches to return (default 60).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'edit_file',
    description: 'Edit an existing workspace file by replacing an exact target substring with replacement text.',
    kind: 'edit',
    requiresApprovalByDefault: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path of the existing file to edit.' },
        target: { type: 'string', description: 'Exact existing text to replace (must match including whitespace).' },
        replacement: { type: 'string', description: 'Replacement text.' },
        replaceAll: { type: 'boolean', description: 'Replace all occurrences instead of requiring a single match (default false).' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or overwrite an existing file inside the workspace.',
    kind: 'edit',
    requiresApprovalByDefault: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path of the file to create or overwrite.' },
        content: { type: 'string', description: 'Full UTF-8 file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command inside the workspace directory and return stdout, stderr, and exit code.',
    kind: 'execute',
    requiresApprovalByDefault: true,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Exact shell command to execute.' },
        cwd: { type: 'string', description: 'Optional relative subdirectory inside workspace.' },
        timeoutSeconds: { type: 'number', description: 'Command timeout in seconds (default 30, max 120).' },
      },
      required: ['command'],
    },
  },
  {
    name: 'eddy_docs',
    description:
      'List, search, or read Eddy Editor and Plugin documentation (token-efficient native tool). Actions: "list", "search", or "show".',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '"list" | "search" | "show" (default "list").' },
        query: { type: 'string', description: 'Search query (for "search") or doc ID like "editor:README.md" (for "show").' },
      },
    },
  },
  {
    name: 'git_status',
    description: 'Return compact Git repository status (branch, ahead/behind, staged/unstaged/untracked files) without spawning a generic shell.',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'git_diff',
    description: 'Return a bounded unified Git diff for a specific file (token-efficient, capped by maxLines).',
    kind: 'read',
    requiresApprovalByDefault: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path of the file to diff.' },
        staged: { type: 'boolean', description: 'Diff staged changes instead of working tree (default false).' },
        maxLines: { type: 'number', description: 'Maximum diff lines to return (default 150, max 400).' },
      },
      required: ['path'],
    },
  },
];

function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * Computes a compact, readable unified diff preview between two text strings.
 */
export function buildUnifiedDiff(oldText: string, newText: string, filePath: string): string {
  const oldLines = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const ctx = 3;
  const ctxStart = Math.max(0, prefix - ctx);
  const oldChangedEnd = oldLines.length - suffix;
  const newChangedEnd = newLines.length - suffix;
  const ctxOldEnd = Math.min(oldLines.length, oldChangedEnd + ctx);
  const ctxNewEnd = Math.min(newLines.length, newChangedEnd + ctx);

  const lines: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${ctxStart + 1},${ctxOldEnd - ctxStart} +${ctxStart + 1},${ctxNewEnd - ctxStart} @@`,
  ];

  for (let i = ctxStart; i < prefix; i++) {
    lines.push(` ${oldLines[i]}`);
  }
  const MAX_CHANGED = 80;
  const removedSlice = oldLines.slice(prefix, oldChangedEnd);
  for (let i = 0; i < Math.min(removedSlice.length, MAX_CHANGED); i++) {
    lines.push(`-${removedSlice[i]}`);
  }
  if (removedSlice.length > MAX_CHANGED) {
    lines.push(`-... (${removedSlice.length - MAX_CHANGED} more removed lines)`);
  }

  const addedSlice = newLines.slice(prefix, newChangedEnd);
  for (let i = 0; i < Math.min(addedSlice.length, MAX_CHANGED); i++) {
    lines.push(`+${addedSlice[i]}`);
  }
  if (addedSlice.length > MAX_CHANGED) {
    lines.push(`+... (${addedSlice.length - MAX_CHANGED} more added lines)`);
  }

  for (let i = oldChangedEnd; i < ctxOldEnd; i++) {
    lines.push(` ${oldLines[i]}`);
  }

  return lines.join('\n');
}

export class WorkspaceToolRegistry {
  private readonly root: string;
  private readonly rootNorm: string;
  private config: EddyConfig;
  private ig: Ignore;
  private undoStack = new Map<string, UndoEntry>();

  constructor(workspaceRoot: string, config: EddyConfig) {
    this.root = path.resolve(workspaceRoot);
    this.rootNorm = process.platform === 'win32' ? this.root.toLowerCase() : this.root;
    this.config = config;
    this.ig = this.buildIgnore();
  }

  public updateConfig(config: EddyConfig) {
    this.config = config;
    this.ig = this.buildIgnore();
  }

  private buildIgnore(): Ignore {
    const ig = ignore();
    if (this.config.explorer?.excludePatterns?.length) {
      ig.add(this.config.explorer.excludePatterns);
    }
    if (this.config.explorer?.respectGitignore !== false) {
      const gi = path.join(this.root, '.gitignore');
      if (fs.existsSync(gi)) {
        try {
          ig.add(fs.readFileSync(gi, 'utf8'));
        } catch {
          // ignore
        }
      }
    }
    return ig;
  }

  public resolveSafePath(rawPath = ''): { absPath: string; relPath: string } {
    const cleaned = rawPath.trim().replace(/^[/\\]+/, '');
    const absPath = path.resolve(this.root, cleaned || '.');
    const absNorm = process.platform === 'win32' ? absPath.toLowerCase() : absPath;
    if (absNorm !== this.rootNorm && !absNorm.startsWith(this.rootNorm + path.sep)) {
      throw new Error(`Access denied: path "${rawPath}" is outside workspace root.`);
    }
    const relPath = toPosix(path.relative(this.root, absPath));
    return { absPath, relPath };
  }

  public previewTool(name: string, args: Record<string, unknown>): ToolPreviewInfo {
    const schema = AGENT_TOOL_SCHEMAS.find((s) => s.name === name);
    const kind: AiToolKind = schema?.kind || 'other';
    const rawPath = typeof args.path === 'string' ? args.path : undefined;

    if (name === 'list_dir') {
      return {
        title: `List directory ${rawPath || '.'}`,
        kind: 'read',
        filePath: rawPath || '.',
        requiresApproval: false,
      };
    }

    if (name === 'read_file') {
      const range =
        typeof args.startLine === 'number'
          ? ` (L${args.startLine}${typeof args.endLine === 'number' ? `-${args.endLine}` : '+'})`
          : '';
      return {
        title: `Read ${rawPath || '(file)'}${range}`,
        kind: 'read',
        filePath: rawPath,
        requiresApproval: false,
      };
    }

    if (name === 'search_workspace') {
      return {
        title: `Search "${String(args.query || '').slice(0, 48)}"`,
        kind: 'read',
        requiresApproval: false,
      };
    }

    if (name === 'edit_file') {
      let diff: string | undefined;
      try {
        if (rawPath && typeof args.target === 'string' && typeof args.replacement === 'string') {
          const { absPath, relPath } = this.resolveSafePath(rawPath);
          if (fs.existsSync(absPath)) {
            const oldText = fs.readFileSync(absPath, 'utf8');
            const nextText = args.replaceAll
              ? oldText.split(args.target).join(args.replacement)
              : oldText.replace(args.target, args.replacement);
            if (nextText !== oldText) {
              diff = buildUnifiedDiff(oldText, nextText, relPath);
            }
          }
        }
      } catch {
        // diff preview is best-effort
      }
      return {
        title: `Edit ${rawPath || '(file)'}`,
        kind: 'edit',
        filePath: rawPath,
        diff,
        requiresApproval: !this.config.ai?.autoApproveEdits,
      };
    }

    if (name === 'write_file') {
      let diff: string | undefined;
      try {
        if (rawPath && typeof args.content === 'string') {
          const { absPath, relPath } = this.resolveSafePath(rawPath);
          const oldText = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
          diff = buildUnifiedDiff(oldText, args.content, relPath);
        }
      } catch {
        // best-effort
      }
      return {
        title: `Write ${rawPath || '(file)'}`,
        kind: 'edit',
        filePath: rawPath,
        diff,
        requiresApproval: !this.config.ai?.autoApproveEdits,
      };
    }

    if (name === 'run_command') {
      const cmd = String(args.command || '').trim();
      return {
        title: `Run: ${cmd.slice(0, 72)}`,
        kind: 'execute',
        requiresApproval: !this.config.ai?.autoApproveCommands,
      };
    }

    if (name === 'eddy_docs') {
      const action = typeof args.action === 'string' ? args.action : 'list';
      const query = typeof args.query === 'string' ? args.query : '';
      return {
        title: query ? `Eddy Docs (${action}: ${query.slice(0, 48)})` : `Eddy Docs (${action})`,
        kind: 'read',
        requiresApproval: false,
      };
    }

    if (name === 'git_status') {
      return {
        title: 'Git Status',
        kind: 'read',
        requiresApproval: false,
      };
    }

    if (name === 'git_diff') {
      const target = typeof args.path === 'string' ? args.path : '';
      return {
        title: target ? `Git Diff: ${target}` : 'Git Diff',
        kind: 'read',
        filePath: target || undefined,
        requiresApproval: false,
      };
    }

    return {
      title: name,
      kind,
      filePath: rawPath,
      requiresApproval: true,
    };
  }

  public async executeTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    try {
      switch (name) {
        case 'list_dir':
          return this.execListDir(args);
        case 'read_file':
          return this.execReadFile(args);
        case 'search_workspace':
          return this.execSearchWorkspace(args);
        case 'edit_file':
          return this.execEditFile(args);
        case 'write_file':
          return this.execWriteFile(args);
        case 'run_command':
          return await this.execRunCommand(args, signal);
        case 'eddy_docs':
          return this.execEddyDocs(args);
        case 'git_status':
          return await this.execGitStatus();
        case 'git_diff':
          return await this.execGitDiff(args);
        default:
          return { ok: false, output: '', error: `Unknown tool: ${name}` };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, output: '', error: message };
    }
  }

  private execListDir(args: Record<string, unknown>): ToolExecutionResult {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const maxEntries = Math.min(300, Math.max(10, Number(args.maxEntries) || 120));
    const { absPath, relPath } = this.resolveSafePath(rawPath);

    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
      return { ok: false, output: '', error: `Directory not found: ${rawPath || '.'}` };
    }

    const entries = fs.readdirSync(absPath, { withFileTypes: true });
    const items: string[] = [];
    for (const entry of entries) {
      const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
      if (entry.name === '.git') continue;
      if (this.ig.ignores(entry.isDirectory() ? `${childRel}/` : childRel)) continue;
      items.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
      if (items.length >= maxEntries) break;
    }

    items.sort((a, b) => {
      const aDir = a.endsWith('/');
      const bDir = b.endsWith('/');
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.localeCompare(b);
    });

    const header = `Directory: ${relPath || '.'} (${items.length} entries)`;
    return {
      ok: true,
      filePath: relPath || '.',
      output: `${header}\n${items.join('\n')}`,
    };
  }

  private execReadFile(args: Record<string, unknown>): ToolExecutionResult {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    if (!rawPath.trim()) return { ok: false, output: '', error: 'path is required' };
    const { absPath, relPath } = this.resolveSafePath(rawPath);

    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      return { ok: false, output: '', error: `File not found: ${rawPath}` };
    }

    const buf = fs.readFileSync(absPath);
    if (isBinaryBuffer(buf)) {
      return { ok: false, output: '', error: `File "${relPath}" is binary.` };
    }

    const allLines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    const startLine = Math.max(1, Number(args.startLine) || 1);
    const maxWindow = 400;
    const requestedEnd = Number(args.endLine) || Math.min(allLines.length, startLine + maxWindow - 1);
    const endLine = Math.min(allLines.length, Math.max(startLine, Math.min(requestedEnd, startLine + maxWindow - 1)));

    const numbered: string[] = [];
    for (let i = startLine; i <= endLine; i++) {
      numbered.push(`${i}: ${allLines[i - 1]}`);
    }

    const footer =
      endLine < allLines.length
        ? `\n... [showing lines ${startLine}-${endLine} of ${allLines.length}; call read_file with startLine=${endLine + 1} to continue]`
        : '';

    return {
      ok: true,
      filePath: relPath,
      output: `File: ${relPath} (lines ${startLine}-${endLine} of ${allLines.length})\n${numbered.join('\n')}${footer}`,
    };
  }

  private execSearchWorkspace(args: Record<string, unknown>): ToolExecutionResult {
    const query = typeof args.query === 'string' ? args.query : '';
    if (!query.trim()) return { ok: false, output: '', error: 'query is required' };

    const useRegex = Boolean(args.regex);
    const caseSensitive = Boolean(args.caseSensitive);
    const maxResults = Math.min(150, Math.max(5, Number(args.maxResults) || 60));

    let matcher: RegExp;
    try {
      const pattern = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matcher = new RegExp(pattern, caseSensitive ? '' : 'i');
    } catch (err) {
      return { ok: false, output: '', error: `Invalid regex: ${(err as Error).message}` };
    }

    const matches: string[] = [];
    const stack: string[] = [this.root];
    let scannedFiles = 0;

    while (stack.length > 0 && matches.length < maxResults && scannedFiles < 3000) {
      const dir = stack.pop()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        const rel = toPosix(path.relative(this.root, full));
        if (this.ig.ignores(entry.isDirectory() ? `${rel}/` : rel)) continue;

        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;

        scannedFiles++;
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512 * 1024) continue;
          const buf = fs.readFileSync(full);
          if (isBinaryBuffer(buf)) continue;
          const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (matcher.test(lines[i])) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
              if (matches.length >= maxResults) break;
            }
          }
        } catch {
          // skip unreadable file
        }
        if (matches.length >= maxResults) break;
      }
    }

    return {
      ok: true,
      output:
        matches.length > 0
          ? `Found ${matches.length} match(es):\n${matches.join('\n')}`
          : `No matches found for "${query}".`,
    };
  }

  private execEditFile(args: Record<string, unknown>): ToolExecutionResult {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const target = typeof args.target === 'string' ? args.target : '';
    const replacement = typeof args.replacement === 'string' ? args.replacement : '';
    const replaceAll = Boolean(args.replaceAll);

    if (!rawPath.trim()) return { ok: false, output: '', error: 'path is required' };
    if (!target) return { ok: false, output: '', error: 'target must be non-empty' };

    const { absPath, relPath } = this.resolveSafePath(rawPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      return { ok: false, output: '', error: `File not found: ${rawPath}` };
    }

    const oldText = fs.readFileSync(absPath, 'utf8');
    // Handle CRLF gracefully if file uses CRLF while LLM sent LF
    const usesCrlf = oldText.includes('\r\n');
    const normalizedOld = oldText.replace(/\r\n/g, '\n');
    const normalizedTarget = target.replace(/\r\n/g, '\n');
    const normalizedReplacement = replacement.replace(/\r\n/g, '\n');

    const occurrences = normalizedOld.split(normalizedTarget).length - 1;
    if (occurrences === 0) {
      return {
        ok: false,
        output: '',
        filePath: relPath,
        error: `Target text not found in "${relPath}". Read the file first and match exact whitespace.`,
      };
    }
    if (occurrences > 1 && !replaceAll) {
      return {
        ok: false,
        output: '',
        filePath: relPath,
        error: `Target text matched ${occurrences} times in "${relPath}". Provide more surrounding context or set replaceAll=true.`,
      };
    }

    const nextNormalized = replaceAll
      ? normalizedOld.split(normalizedTarget).join(normalizedReplacement)
      : normalizedOld.replace(normalizedTarget, normalizedReplacement);
    const nextText = usesCrlf ? nextNormalized.replace(/\n/g, '\r\n') : nextNormalized;

    const undoId = this.recordUndo(relPath, absPath, true, oldText);
    fs.writeFileSync(absPath, nextText, 'utf8');
    const diff = buildUnifiedDiff(normalizedOld, nextNormalized, relPath);

    return {
      ok: true,
      filePath: relPath,
      diff,
      undoId,
      output: `Successfully edited ${relPath} (${occurrences} replacement${occurrences > 1 ? 's' : ''}).`,
    };
  }

  private execWriteFile(args: Record<string, unknown>): ToolExecutionResult {
    const rawPath = typeof args.path === 'string' ? args.path : '';
    const content = typeof args.content === 'string' ? args.content : '';
    if (!rawPath.trim()) return { ok: false, output: '', error: 'path is required' };

    const { absPath, relPath } = this.resolveSafePath(rawPath);
    const existedBefore = fs.existsSync(absPath);
    const oldText = existedBefore ? fs.readFileSync(absPath, 'utf8') : '';

    const dir = path.dirname(absPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const undoId = this.recordUndo(relPath, absPath, existedBefore, oldText);
    fs.writeFileSync(absPath, content, 'utf8');
    const diff = buildUnifiedDiff(oldText, content, relPath);

    return {
      ok: true,
      filePath: relPath,
      diff,
      undoId,
      output: existedBefore
        ? `Updated ${relPath} (${content.length} chars).`
        : `Created ${relPath} (${content.length} chars).`,
    };
  }

  private execRunCommand(
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) {
      return Promise.resolve({ ok: false, output: '', error: 'command is required' });
    }

    const cwdArg = typeof args.cwd === 'string' ? args.cwd : '';
    const { absPath: cwd } = this.resolveSafePath(cwdArg);
    const rawTimeout =
      typeof args.timeoutSeconds === 'number'
        ? args.timeoutSeconds
        : (this.config?.ai?.commandTimeoutSeconds ?? 0);
    const timeoutSec = rawTimeout > 0 ? Math.max(2, rawTimeout) : 0;

    return new Promise((resolve) => {
      const shellExe = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
      const shellArgs =
        process.platform === 'win32'
          ? ['-NoProfile', '-NonInteractive', '-Command', command]
          : ['-c', command];

      const child = spawn(shellExe, shellArgs, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, ...getChatSecretEnvMap() },
      });

      let stdout = '';
      let stderr = '';
      let done = false;
      const MAX_OUT = 24_000;

      const killTree = () => {
        if (process.platform === 'win32' && child.pid) {
          try {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            return;
          } catch {
            // fallback
          }
        }
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };

      const finish = (res: ToolExecutionResult) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      };

      const onAbort = () => {
        killTree();
        finish({ ok: false, output: redactChatSecrets(stdout), error: 'Command aborted by user.' });
      };

      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      const timer =
        timeoutSec > 0
          ? setTimeout(() => {
              killTree();
              finish({
                ok: false,
                output: redactChatSecrets(`${stdout}\n${stderr}`.trim()),
                error: `Command timed out after ${timeoutSec}s.`,
              });
            }, timeoutSec * 1000)
          : null;

      child.stdout.on('data', (d: Buffer) => {
        if (stdout.length < MAX_OUT) stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        if (stderr.length < MAX_OUT) stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        finish({ ok: false, output: redactChatSecrets(stdout), error: redactChatSecrets(err.message) });
      });
      child.on('close', (code) => {
        const combined = redactChatSecrets(
          [
            stdout.trim() ? `STDOUT:\n${stdout.trim()}` : '',
            stderr.trim() ? `STDERR:\n${stderr.trim()}` : '',
            `Exit code: ${code ?? 0}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        );

        finish({
          ok: code === 0,
          output: combined,
          error: code === 0 ? undefined : `Command exited with code ${code}`,
        });
      });
    });
  }

  private recordUndo(
    relPath: string,
    absPath: string,
    existedBefore: boolean,
    previousContent: string,
  ): string {
    const id = `undo-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.undoStack.set(id, {
      id,
      relPath,
      absPath,
      existedBefore,
      previousContent,
      createdAt: Date.now(),
    });
    // Keep at most 100 recent undo snapshots in memory
    if (this.undoStack.size > 100) {
      const oldest = this.undoStack.keys().next().value;
      if (oldest) this.undoStack.delete(oldest);
    }
    return id;
  }

  public undoEdit(undoId: string): { ok: boolean; path?: string; action?: 'restored' | 'deleted'; error?: string } {
    const entry = this.undoStack.get(undoId);
    if (!entry) {
      return { ok: false, error: 'Undo snapshot not found or expired.' };
    }
    try {
      if (entry.existedBefore) {
        fs.writeFileSync(entry.absPath, entry.previousContent, 'utf8');
      } else if (fs.existsSync(entry.absPath)) {
        fs.unlinkSync(entry.absPath);
      }
      this.undoStack.delete(undoId);
      return {
        ok: true,
        path: entry.relPath,
        action: entry.existedBefore ? 'restored' : 'deleted',
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private execEddyDocs(args: Record<string, unknown>): ToolExecutionResult {
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'list';
    const query = typeof args.query === 'string' ? args.query.trim() : '';

    if (action === 'show' || action === 'get') {
      if (!query) return { ok: false, output: '', error: 'Missing doc ID in query.' };
      const found = getDocumentationContent(query, this.root);
      if (!found) return { ok: false, output: '', error: `Documentation not found: ${query}` };
      const body = found.content.length > 18000 ? `${found.content.slice(0, 18000)}\n...[truncated]` : found.content;
      return { ok: true, output: `# ${found.doc.title} (${found.doc.id})\n\n${body}` };
    }

    if (action === 'search') {
      if (!query) return { ok: false, output: '', error: 'Missing search query.' };
      const results = searchDocumentations(query, this.root);
      if (results.length === 0) return { ok: true, output: `No Eddy docs matched "${query}".` };
      const lines = results.slice(0, 10).map((r) => `[${r.doc.sectionTitle}] ${r.doc.id} — ${r.doc.title}\n  ${r.matches.slice(0, 2).join('\n  ')}`);
      return { ok: true, output: lines.join('\n') };
    }

    const sections = listDocumentationSections(this.root);
    const lines = sections.map(
      (s) => `## ${s.title} (${s.kind})\n` + s.docs.map((d) => `- ${d.id}: ${d.title}`).join('\n'),
    );
    return { ok: true, output: lines.join('\n\n') };
  }

  private async execGitStatus(): Promise<ToolExecutionResult> {
    const git = new GitService(this.root);
    const st = await git.getStatus();
    if (!st.isRepo) return { ok: true, output: 'Not a Git repository.' };
    const header = `Branch: ${st.branch}${st.upstream ? ` (${st.upstream})` : ''} | ahead=${st.ahead} behind=${st.behind} | staged=${st.stagedCount} unstaged=${st.unstagedCount} untracked=${st.untrackedCount} conflicted=${st.conflictedCount}`;
    const files = st.files.slice(0, 80).map((f) => `  ${f.displayCode} ${f.path}${f.staged ? ' [staged]' : ''}`);
    if (st.files.length > 80) files.push(`  ... (+${st.files.length - 80} more files)`);
    return { ok: true, output: [header, ...files].join('\n') };
  }

  private async execGitDiff(args: Record<string, unknown>): Promise<ToolExecutionResult> {
    const filePath = typeof args.path === 'string' ? args.path.trim() : '';
    if (!filePath) return { ok: false, output: '', error: 'Missing required parameter: path' };
    const staged = args.staged === true;
    const maxLines = Math.min(400, Math.max(20, Number(args.maxLines) || 150));
    const git = new GitService(this.root);
    const res = await git.getDiff(filePath, staged);
    const lines = res.diff.split(/\r?\n/);
    const out =
      lines.length > maxLines
        ? [...lines.slice(0, maxLines), `... (${lines.length - maxLines} more lines truncated)`].join('\n')
        : res.diff;
    return { ok: true, output: redactChatSecrets(out || '(no diff)') };
  }
}
