#!/usr/bin/env node
/**
 * Plugin Isolation Checker for EddyEditor Core (`src/`).
 * Ensures the core codebase (`src/client`, `src/server`, `src/shared`) is NOT contaminated
 * with imports or hardcoded dependencies on specific plugins in `plugins/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const srcDir = path.join(repoRoot, 'src');
const pluginsDir = path.join(repoRoot, 'plugins');

const pluginIds = fs.existsSync(pluginsDir)
  ? fs
      .readdirSync(pluginsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  : [];

const ALLOWED_FILES = new Set([
  // Explicit legacy migration warning registry & CLI hint
  'src/server/updates/configWarnings.ts',
  'src/server/cli.ts',
]);

const FORBIDDEN_PATTERNS = [
  { name: 'Import from root plugins/ directory', regex: /from\s+['"][^'"]*(?:\.\.\/){2,}plugins\/[^'"]+['"]/ },
  { name: 'Hardcoded jiraTypes import', regex: /jiraTypes(?:\.js)?/ },
  { name: 'Hardcoded jira tab kind', regex: /tab\.kind\s*[!=]==?\s*['"]jira['"]/ },
  { name: 'Hardcoded JiraConfig type', regex: /\bJiraConfig\b/ },
];

for (const id of pluginIds) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  FORBIDDEN_PATTERNS.push({
    name: `Hardcoded plugin ID "${id}"`,
    regex: new RegExp(`['"\`]${escaped}['"\`]`),
  });
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(srcDir);
const violations = [];

for (const file of files) {
  const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
  if (ALLOWED_FILES.has(rel)) continue;
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(line)) {
        violations.push({ file: rel, line: i + 1, rule: rule.name, snippet: line.trim() });
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`\n[check:plugin-isolation] Found ${violations.length} plugin contamination violation(s) in src/:\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} — ${v.rule}`);
    console.error(`    ${v.snippet}`);
  }
  console.error('\nCore code in src/ must remain 100% plugin-agnostic. Use the generic Plugin API instead.\n');
  process.exit(1);
}

console.log(`[check:plugin-isolation] OK — scanned ${files.length} core files, 0 plugin dependencies found.`);
