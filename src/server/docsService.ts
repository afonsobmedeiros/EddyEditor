import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DocEntry {
  id: string;
  sectionId: string;
  sectionTitle: string;
  title: string;
  relPath: string;
  absPath: string;
  sizeBytes: number;
  summary: string;
}

export interface DocSection {
  id: string;
  title: string;
  kind: 'editor' | 'plugin';
  pluginId?: string;
  pluginVersion?: string;
  description?: string;
  docs: DocEntry[];
}

function getEddyRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works both from src/server/ and dist/server/
  return path.resolve(here, '..', '..');
}

function extractSummary(absPath: string): string {
  try {
    const raw = fs.readFileSync(absPath, 'utf8').slice(0, 1200);
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('---') || t.startsWith('>') || t.startsWith('![')) continue;
      return t.slice(0, 140);
    }
  } catch {
    // ignore
  }
  return '';
}

function collectMarkdownFilesInDir(dir: string, maxDepth = 2): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (cur: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory() && depth < maxDepth) {
        walk(full, depth + 1);
      } else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out;
}

function makeDocEntry(
  id: string,
  sectionId: string,
  sectionTitle: string,
  title: string,
  relPath: string,
  absPath: string,
): DocEntry {
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(absPath).size;
  } catch {
    // ignore
  }
  return {
    id,
    sectionId,
    sectionTitle,
    title,
    relPath: relPath.replace(/\\/g, '/'),
    absPath,
    sizeBytes,
    summary: extractSummary(absPath),
  };
}

export function listDocumentationSections(workspaceRoot?: string): DocSection[] {
  const eddyRoot = getEddyRoot();
  const sections: DocSection[] = [];

  // 1. Editor & Core section
  const editorDocs: DocEntry[] = [];
  const coreCandidates = [
    { file: 'README.md', title: 'README — Overview & Usage' },
    { file: 'context.md', title: 'Architecture & API Context (context.md)' },
    { file: 'CHANGELOG.md', title: 'Changelog' },
    { file: 'AGENTS.md', title: 'Security & Privacy Rules (AGENTS.md)' },
  ];
  for (const c of coreCandidates) {
    const abs = path.join(eddyRoot, c.file);
    if (fs.existsSync(abs)) {
      editorDocs.push(makeDocEntry(`editor:${c.file}`, 'editor', 'Editor', c.title, c.file, abs));
    }
  }
  for (const abs of collectMarkdownFilesInDir(path.join(eddyRoot, 'docs'), 2)) {
    const rel = path.relative(eddyRoot, abs).replace(/\\/g, '/');
    const base = path.basename(abs, path.extname(abs));
    editorDocs.push(makeDocEntry(`editor:${rel}`, 'editor', 'Editor', base, rel, abs));
  }

  sections.push({
    id: 'editor',
    title: 'Editor',
    kind: 'editor',
    description: 'Documentação oficial do núcleo do EddyEditor, arquitetura, APIs, CLI, dependências e performance.',
    docs: editorDocs,
  });

  // 2. Plugin sections (built-in plugins/ + global ~/.eddy/plugins/ + workspace .eddy/plugins/)
  const pluginDirsToScan = [
    path.join(eddyRoot, 'plugins'),
    path.join(os.homedir(), '.eddy', 'plugins'),
    ...(workspaceRoot ? [path.join(workspaceRoot, '.eddy', 'plugins')] : []),
  ];

  const seenPluginIds = new Set<string>();
  for (const parentDir of pluginDirsToScan) {
    if (!fs.existsSync(parentDir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(parentDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const pluginDir = path.join(parentDir, ent.name);
      const manifestPath = path.join(pluginDir, 'eddy-plugin.json');
      if (!fs.existsSync(manifestPath)) continue;

      let manifest: { id?: string; name?: string; version?: string; description?: string } = {};
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch {
        continue;
      }

      const pluginId = (manifest.id || ent.name).trim();
      if (seenPluginIds.has(pluginId)) continue;
      seenPluginIds.add(pluginId);

      const pluginName = manifest.name || pluginId;
      const secId = `plugin:${pluginId}`;
      const mdFiles = collectMarkdownFilesInDir(pluginDir, 2);
      const docs: DocEntry[] = mdFiles.map((abs) => {
        const rel = path.relative(pluginDir, abs).replace(/\\/g, '/');
        const title = rel.toLowerCase() === 'readme.md' ? `${pluginName} — README` : rel;
        return makeDocEntry(`${secId}:${rel}`, secId, pluginName, title, rel, abs);
      });

      // Always include eddy-plugin.json manifest as reference doc if no README or alongside README
      docs.push(
        makeDocEntry(
          `${secId}:eddy-plugin.json`,
          secId,
          pluginName,
          `${pluginName} — Manifest (eddy-plugin.json)`,
          'eddy-plugin.json',
          manifestPath,
        ),
      );

      sections.push({
        id: secId,
        title: pluginName,
        kind: 'plugin',
        pluginId,
        pluginVersion: manifest.version,
        description: manifest.description,
        docs,
      });
    }
  }

  return sections;
}

export function getDocumentationContent(
  docId: string,
  workspaceRoot?: string,
): { doc: DocEntry; content: string } | null {
  const sections = listDocumentationSections(workspaceRoot);
  for (const sec of sections) {
    const found = sec.docs.find((d) => d.id === docId);
    if (found) {
      try {
        const content = fs.readFileSync(found.absPath, 'utf8');
        return { doc: found, content };
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function searchDocumentations(
  query: string,
  workspaceRoot?: string,
): Array<{ doc: DocEntry; matches: string[] }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const sections = listDocumentationSections(workspaceRoot);
  const results: Array<{ doc: DocEntry; matches: string[] }> = [];
  for (const sec of sections) {
    for (const doc of sec.docs) {
      const matches: string[] = [];
      if (doc.title.toLowerCase().includes(q) || doc.relPath.toLowerCase().includes(q)) {
        matches.push(`Title match: ${doc.title}`);
      }
      try {
        const lines = fs.readFileSync(doc.absPath, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            matches.push(`L${i + 1}: ${lines[i].trim().slice(0, 140)}`);
            if (matches.length >= 4) break;
          }
        }
      } catch {
        // ignore
      }
      if (matches.length > 0) {
        results.push({ doc, matches });
      }
    }
  }
  return results;
}
