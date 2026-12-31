#!/usr/bin/env node
/**
 * EddyEditor Security & Sensitive Data Validator
 *
 * Scans staged changes (--staged) or all tracked/workspace files (--all) for:
 *  - Forbidden sensitive filenames (.env, *.key, *.pem, secrets.json, .insights/)
 *  - Hardcoded secrets, API keys, tokens, JWTs, private keys
 *  - Corporate / non-placeholder Jira, GitHub Enterprise, Confluence, Azure DevOps URLs
 *  - Local OS user paths (C:\Users\<name>, /Users/<name>, /home/<name>)
 *  - Suspicious non-generic Jira-style ticket prefixes (e.g. CORP-1234)
 *  - Non-personal / corporate git author email on commit
 *  - Optional private machine-local blocklist (.git/eddy-blocklist.txt or ~/.eddy/security-blocklist.txt)
 *
 * Usage:
 *   node scripts/check-sensitive-data.mjs --staged
 *   node scripts/check-sensitive-data.mjs --all
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const args = new Set(process.argv.slice(2));
const modeStaged = args.has('--staged') || !args.has('--all');
const repoRoot = process.cwd();

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.zip', '.gz', '.tar', '.7z', '.exe', '.dll', '.pdb', '.node', '.so', '.dylib',
  '.pdf', '.mp4', '.mp3', '.wav',
]);

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build-stage', 'release', '.eddy',
]);

const SKIP_FILES = new Set([
  'package-lock.json',
  'scripts/check-sensitive-data.mjs',
]);

// Safe generic domains allowed in docs/examples/placeholders
const SAFE_DOMAINS = new Set([
  'github.com',
  'api.github.com',
  'gitlab.com',
  'raw.githubusercontent.com',
  'afonsobmedeiros.github.io',
  'microsoft.github.io',
  'generativelanguage.googleapis.com',
  'api.anthropic.com',
  'api.openai.com',
  'registry.npmjs.org',
  'localhost',
  '127.0.0.1',
  'example.com',
  'example.org',
  'company.com',
  'empresa.com',
  'jira.company.com',
  'jira.empresa.com',
  'github.company.com',
  'github.empresa.com',
  'company.atlassian.net',
  'your-domain.atlassian.net',
  'your-company.atlassian.net',
  'acme.atlassian.net',
  'schemas.microsoft.com',
  'www.w3.org',
  'json-schema.org',
  'microsoft.com',
  'docs.microsoft.com',
  'learn.microsoft.com',
]);

// Safe generic ticket/code prefixes (uppercase 2-10 chars followed by -digits)
const SAFE_TICKET_PREFIXES = new Set([
  // Generic Jira/example keys
  'PROJ', 'APP', 'EDDY', 'DEMO', 'TASK', 'TEST', 'SAMPLE', 'EXAMPLE', 'ACME', 'ISSUE', 'BUG', 'FEAT', 'KEY', 'ABC', 'XYZ',
  // Standard encodings / crypto / protocols / tech identifiers
  'UTF', 'UTF8', 'ISO', 'RFC', 'AES', 'SHA', 'RSA', 'HMAC', 'PBKDF', 'ECDSA', 'X',
  'HTTP', 'HTTPS', 'HTML', 'CSS', 'JSON', 'YAML', 'TOML', 'XML', 'XAML', 'SQL',
  'ES', 'ECMA', 'NODE', 'NET', 'WIN', 'MAC', 'OSX', 'LINUX', 'POSIX', 'UNIX', 'ARM', 'AMD',
  'VS', 'VSCODE', 'LSP', 'DAP', 'MCP', 'ACP', 'CLI', 'API', 'SDK', 'PAT', 'JWT', 'SSO', 'IIS', 'PTY', 'CDP',
  'EF', 'ASP', 'DOTNET', 'CSHARP', 'PY', 'TS', 'JS', 'RB', 'GO', 'JDK', 'JVM',
  'GPT', 'CLAUDE', 'GEMINI', 'LLAMA', 'QWEN', 'DEEPSEEK', 'MISTRAL', 'CODEX', 'SONNET', 'OPUS', 'HAIKU', 'FLASH', 'PRO',
  'ALTO', 'MEDIO', 'BAIXO', 'CRITICO', 'WARN', 'ERR', 'SEC', 'CVE', 'CWE', 'MIT', 'BSD', 'GPL', 'APACHE',
  'CTRL', 'ALT', 'SHIFT', 'CMD', 'META', 'TAB', 'ESC', 'F',
  'BASE', 'HEX', 'PNG', 'SVG', 'ICO', 'JPG', 'PDF', 'ZIP', 'TAR', 'GZIP', 'CRLF', 'LF',
  'SUB', 'PRE', 'POST', 'AUTO', 'READ', 'WRITE', 'MULTI', 'SINGLE', 'FULL', 'HALF', 'CROSS', 'SIDE', 'IN', 'OUT',
]);

const FORBIDDEN_FILE_PATTERNS = [
  { regex: /(^|\/)\.env(\..+)?$/i, exclude: /(^|\/)\.env\.example$/i, label: 'Environment file (.env)' },
  { regex: /(^|\/)\.insights(\/|$)/i, label: 'Untracked Jira insights directory (.insights/)' },
  { regex: /\.(key|pem|p12|pfx|jks|keystore)$/i, label: 'Private key / certificate file' },
  { regex: /(^|\/)(\.vault\.key|secrets\.json|.*\.secrets\.json)$/i, label: 'Vault key or secrets file' },
];

const SECRET_PATTERNS = [
  { name: 'Private Key Block', regex: /-----BEGIN\s+(?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'GitHub Token (ghp_/gho_/ghu_/ghs_/ghr_)', regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Anthropic API Key', regex: /\bsk-ant-[A-Za-z0-9\-_]{20,}\b/ },
  { name: 'OpenAI API Key', regex: /\bsk-(?:proj-)?[A-Za-z0-9]{24,}\b/ },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z\-_]{30,}\b/ },
  { name: 'AWS Access Key ID', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Atlassian API Token', regex: /\bATATT3x[A-Za-z0-9\-_=]{20,}\b/ },
  { name: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z\-]{10,}\b/ },
  { name: 'Hardcoded JWT', regex: /\beyJ[A-Za-z0-9\-_]{15,}\.eyJ[A-Za-z0-9\-_]{15,}\.[A-Za-z0-9\-_]{15,}\b/ },
  { name: 'Hardcoded Bearer/Basic Auth Header', regex: /Authorization["']?\s*[:=]\s*["'](?:Bearer|Basic)\s+[A-Za-z0-9\-_.+/=]{16,}["']/i },
];

const LOCAL_PATH_PATTERNS = [
  { name: 'Windows User Profile Path', regex: /[A-Za-z]:\\Users\\(?!<|your|user|username|\$\{|\.\.\.)([A-Za-z0-9._-]{2,})\\/i },
  { name: 'macOS User Profile Path', regex: /\/Users\/(?!<|your|user|username|\$\{|\.\.\.)([A-Za-z0-9._-]{2,})\// },
  { name: 'Linux Home User Path', regex: /\/home\/(?!<|your|user|username|\$\{|\.\.\.)([A-Za-z0-9._-]{2,})\// },
  { name: 'Local Portuguese Projects Path', regex: /[A-Za-z]:\\Projetos\\/i },
];

const PROPRIETARY_URL_REGEX = /https?:\/\/([a-z0-9.-]*(?:jira|confluence|bitbucket|gitlab|github|devops|visualstudio|azure|slack|intranet|internal|corp)[a-z0-9.-]*\.[a-z]{2,})(?:[:/\s"'`)]|$)/gi;

const TICKET_KEY_REGEX = /\b([A-Z]{2,10})-(\d{2,6})\b/g;

function runGit(gitArgs) {
  return execFileSync('git', ['-c', `safe.directory=${repoRoot.replace(/\\/g, '/')}`, ...gitArgs], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function loadPrivateBlocklist() {
  const candidates = [
    path.join(repoRoot, '.git', 'eddy-blocklist.txt'),
    path.join(os.homedir(), '.eddy', 'security-blocklist.txt'),
  ];
  const terms = [];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        terms.push(line);
      }
    } catch {
      // ignore unreadable local blocklist
    }
  }
  return terms;
}

function walkWorkspace(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkWorkspace(full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

function getTargetFiles() {
  if (modeStaged) {
    try {
      const output = runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
      return output ? output.split(/\r?\n/).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return walkWorkspace(repoRoot);
}

function checkGitIdentity(findings) {
  let email = '';
  try {
    email = runGit(['config', 'user.email']);
  } catch {
    return;
  }
  if (!email) return;

  const allowedPersonalDomains = new Set([
    'gmail.com',
    'users.noreply.github.com',
    'outlook.com',
    'hotmail.com',
    'proton.me',
    'protonmail.com',
    'icloud.com',
    'yahoo.com',
    ...(process.env.EDDY_ALLOWED_EMAIL_DOMAINS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ]);

  const atIdx = email.lastIndexOf('@');
  const domain = atIdx >= 0 ? email.slice(atIdx + 1).toLowerCase() : '';
  if (domain && !allowedPersonalDomains.has(domain)) {
    findings.push({
      severity: 'ERROR',
      file: '.git/config',
      line: 0,
      rule: 'Git Author Email',
      detail: `Configured git user.email "${email}" uses non-personal domain "${domain}". Set a local personal or GitHub noreply email: git config --local user.email "<personal-email>"`,
    });
  }
}

function scanFile(relPath, privateBlocklist, findings) {
  const normalized = relPath.replace(/\\/g, '/');
  if (SKIP_FILES.has(normalized)) return;

  for (const pat of FORBIDDEN_FILE_PATTERNS) {
    if (pat.regex.test(normalized) && !(pat.exclude && pat.exclude.test(normalized))) {
      findings.push({
        severity: 'ERROR',
        file: normalized,
        line: 0,
        rule: 'Forbidden File',
        detail: `${pat.label} must never be committed.`,
      });
    }
  }

  const ext = path.extname(normalized).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return;

  const absPath = path.join(repoRoot, normalized);
  if (!fs.existsSync(absPath)) return;

  let content;
  try {
    const stat = fs.statSync(absPath);
    if (stat.size > 2 * 1024 * 1024) return;
    content = fs.readFileSync(absPath, 'utf8');
  } catch {
    return;
  }

  if (content.includes('\0')) return;

  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // 1. Secrets & tokens
    for (const pat of SECRET_PATTERNS) {
      if (pat.regex.test(line)) {
        findings.push({
          severity: 'ERROR',
          file: normalized,
          line: lineNum,
          rule: pat.name,
          detail: line.trim().slice(0, 140),
        });
      }
    }

    // 2. Local OS paths
    for (const pat of LOCAL_PATH_PATTERNS) {
      if (pat.regex.test(line)) {
        findings.push({
          severity: 'ERROR',
          file: normalized,
          line: lineNum,
          rule: pat.name,
          detail: line.trim().slice(0, 140),
        });
      }
    }

    // 3. Non-placeholder Jira / GitHub Enterprise / internal URLs
    PROPRIETARY_URL_REGEX.lastIndex = 0;
    let urlMatch;
    while ((urlMatch = PROPRIETARY_URL_REGEX.exec(line)) !== null) {
      const host = urlMatch[1].toLowerCase();
      if (!SAFE_DOMAINS.has(host)) {
        findings.push({
          severity: 'ERROR',
          file: normalized,
          line: lineNum,
          rule: 'Non-Placeholder Enterprise/Internal URL',
          detail: `Host "${host}" — ${line.trim().slice(0, 120)}`,
        });
      }
    }

    // 4. Suspicious Jira-style ticket keys outside generic allowlist
    // Skip minified/CSS color/regex lines or SVG data URLs
    if (line.length < 500) {
      TICKET_KEY_REGEX.lastIndex = 0;
      let tkMatch;
      while ((tkMatch = TICKET_KEY_REGEX.exec(line)) !== null) {
        const prefix = tkMatch[1];
        if (!SAFE_TICKET_PREFIXES.has(prefix)) {
          findings.push({
            severity: 'ERROR',
            file: normalized,
            line: lineNum,
            rule: 'Potential Proprietary Ticket Prefix',
            detail: `Found "${tkMatch[0]}" — use generic examples like PROJ-123 or EDDY-142. Context: ${line.trim().slice(0, 110)}`,
          });
        }
      }
    }

    // 5. Optional machine-local private blocklist (never committed)
    for (const term of privateBlocklist) {
      if (line.toLowerCase().includes(term.toLowerCase())) {
        findings.push({
          severity: 'ERROR',
          file: normalized,
          line: lineNum,
          rule: 'Local Private Blocklist Match',
          detail: `Matched local blocklist entry in ${normalized}:${lineNum}`,
        });
      }
    }
  }
}

const findings = [];
checkGitIdentity(findings);

const privateBlocklist = loadPrivateBlocklist();
const files = getTargetFiles();

for (const file of files) {
  scanFile(file, privateBlocklist, findings);
}

if (findings.length > 0) {
  console.error(`\n[eddy-security] FAILED — ${findings.length} issue(s) found (${modeStaged ? 'staged' : 'full repo'} scan):\n`);
  for (const f of findings) {
    const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
    console.error(`  [${f.severity}] ${f.rule} @ ${loc}`);
    console.error(`          ${f.detail}`);
  }
  console.error('\nFix the issues above before committing. See AGENTS.md for security & privacy rules.\n');
  process.exit(1);
} else {
  console.log(`[eddy-security] OK — scanned ${files.length} file(s) (${modeStaged ? 'staged' : 'full repo'}), 0 sensitive/proprietary issues found.`);
}
