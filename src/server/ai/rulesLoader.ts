import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiRuleFileInfo } from '../../shared/types.js';

const MAX_RULE_FILE_CHARS = 24_000;

export interface LoadedRulesResult {
  files: AiRuleFileInfo[];
  combinedPrompt: string;
}

export function getGlobalRulesPath(): string {
  return path.join(os.homedir(), '.eddy', 'rules.md');
}

export function getWorkspaceRulesPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, '.eddy', 'rules.md');
}

/**
 * Loads global (~/.eddy/rules.md) and workspace (.eddy/rules.md, AGENTS.md, CLAUDE.md)
 * instruction files to inject into AI Agent system prompts.
 */
export function loadAiRules(workspaceRoot: string, enabled = true, maxRuleFileChars = 0): LoadedRulesResult {
  if (!enabled) {
    return { files: [], combinedPrompt: '' };
  }

  const candidates: Array<{ scope: 'global' | 'workspace'; absPath: string; relOrAbs: string; label: string }> = [
    {
      scope: 'global',
      absPath: getGlobalRulesPath(),
      relOrAbs: getGlobalRulesPath(),
      label: '~/.eddy/rules.md',
    },
    {
      scope: 'workspace',
      absPath: path.join(workspaceRoot, '.eddy', 'rules.md'),
      relOrAbs: '.eddy/rules.md',
      label: '.eddy/rules.md',
    },
    {
      scope: 'workspace',
      absPath: path.join(workspaceRoot, 'AGENTS.md'),
      relOrAbs: 'AGENTS.md',
      label: 'AGENTS.md',
    },
    {
      scope: 'workspace',
      absPath: path.join(workspaceRoot, 'CLAUDE.md'),
      relOrAbs: 'CLAUDE.md',
      label: 'CLAUDE.md',
    },
  ];

  const files: AiRuleFileInfo[] = [];
  const sections: string[] = [];

  for (const cand of candidates) {
    try {
      if (!fs.existsSync(cand.absPath) || !fs.statSync(cand.absPath).isFile()) continue;
      const raw = fs.readFileSync(cand.absPath, 'utf8').trim();
      if (!raw) continue;
      const content =
        maxRuleFileChars > 0 && raw.length > maxRuleFileChars
          ? `${raw.slice(0, maxRuleFileChars)}\n... [truncated]`
          : raw;
      files.push({
        scope: cand.scope,
        path: cand.relOrAbs,
        label: cand.label,
        chars: raw.length,
      });
      sections.push(`### Rules from ${cand.label}\n${content}`);
    } catch {
      // ignore unreadable rule file
    }
  }

  const combinedPrompt =
    sections.length > 0
      ? `\n\n## Workspace & User Rules\nFollow these project and user instructions strictly:\n\n${sections.join('\n\n')}`
      : '';

  return { files, combinedPrompt };
}

const STARTER_RULES_TEMPLATE = `# Project AI Rules

- Follow existing code style, naming conventions, and folder structure in this repository.
- Keep edits minimal, focused, and verified with typecheck/build when applicable.
- Prefer clear, concise explanations in the user's language.
`;

export function createStarterRulesFile(
  scope: 'workspace' | 'global',
  workspaceRoot: string,
): { path: string; relativePath?: string; created: boolean } {
  const targetAbs =
    scope === 'global' ? getGlobalRulesPath() : getWorkspaceRulesPath(workspaceRoot);
  const dir = path.dirname(targetAbs);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const existed = fs.existsSync(targetAbs);
  if (!existed) {
    fs.writeFileSync(targetAbs, STARTER_RULES_TEMPLATE, 'utf8');
  }
  return {
    path: targetAbs,
    relativePath: scope === 'workspace' ? '.eddy/rules.md' : undefined,
    created: !existed,
  };
}
