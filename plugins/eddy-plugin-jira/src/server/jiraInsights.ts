import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  JiraConfig,
  JiraInsightFileInfo,
  JiraInsightsState,
  JiraIssueDetail,
  JiraPreparedWorkflowResponse,
  JiraWorkflowConfig,
} from '../jiraTypes.js';

const DEFAULT_WORKFLOW: JiraWorkflowConfig = {
  runnerMode: 'ai-chat',
  aiProfileId: '',
  cliCommand: '',
  showInsightsButton: true,
  showDevelopButton: true,
  autoDiscoverMdFiles: true,
  projectMdFiles: [],
  baseBranch: 'develop',
  branchPattern: 'feature/{ID-TASK}-{slug-curto}',
  commitPattern: 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo',
  testCommand: '',
  prTemplate: 'Resumo técnico, motivação, como testar e checklist de impacto',
  defaultReviewers: '',
  customInsightsPrompt: '',
  customDevelopPrompt: '',
};

export const PROMPT_TEMPLATE_VARIABLES: Array<{ token: string; description: string }> = [
  { token: '{{KEY}}', description: 'Chave da task no Jira (ex: PROJ-123)' },
  { token: '{{SUMMARY}}', description: 'Título/resumo da task no Jira' },
  { token: '{{INSIGHTS_DIR}}', description: 'Pasta não trackeada .insights/<KEY>' },
  { token: '{{SNAPSHOT_FILE}}', description: 'Caminho do snapshot .insights/<KEY>/00-jira-task.md' },
  { token: '{{PROJECT_MD_FILES}}', description: 'Lista dos arquivos .md de contexto do projeto' },
  { token: '{{EXISTING_INSIGHTS}}', description: 'Lista dos arquivos .md já gerados em .insights/<KEY>/' },
  { token: '{{TEAM_STANDARDS}}', description: 'Bloco completo de Configurações e Padrões da Equipe' },
  { token: '{{CONTEXT_SECTION}}', description: 'Bloco completo de Arquivos de Contexto do Projeto & Task' },
  { token: '{{BASE_BRANCH}}', description: 'Branch base configurada (ex: develop)' },
  { token: '{{BRANCH_PATTERN}}', description: 'Padrão de nome de branch configurado' },
  { token: '{{SUGGESTED_BRANCH}}', description: 'Nome de branch sugerido para esta task' },
  { token: '{{COMMIT_PATTERN}}', description: 'Padrão de commit configurado' },
  { token: '{{TEST_COMMAND}}', description: 'Comando de testes configurado' },
  { token: '{{PR_TEMPLATE}}', description: 'Template/padrão de PR configurado' },
  { token: '{{REVIEWERS}}', description: 'Revisores padrão configurados' },
];

export const DEFAULT_INSIGHTS_PROMPT_TEMPLATE = `# Papel e Objetivo
Você é um Engenheiro de Software Sênior autônomo. Sua missão agora é executar com **maestria** a **Etapa 1 (Leitura, Análise Profunda e Levantamento de Insights)** da tarefa \`{{KEY}}\` do Jira, seguindo rigorosamente os padrões de código, arquitetura, documentação (\`.md\`) e Git do repositório atual, salvando os documentos separados por contexto na pasta não trackeada \`{{INSIGHTS_DIR}}/\` e parando no **Checkpoint 1** para validação humana.

{{TEAM_STANDARDS}}

{{CONTEXT_SECTION}}

---

# Fluxo Obrigatório desta Execução — Etapa 1: Levantamento de Insights

1. **Leitura Completa da Task e Documentação do Projeto:**
   - Leia o arquivo \`{{SNAPSHOT_FILE}}\` contendo todos os detalhes da task \`{{KEY}}\` (título, descrição, critérios de aceite, comentários, subtarefas e metadados).
   - Leia os arquivos \`.md\` do projeto listados acima para absorver arquitetura, padrões, regras e convenções existentes.
2. **Mapeamento Profundo da Base de Código:**
   - Inspecione os diretórios, classes, serviços, controllers, componentes, configurações e testes relevantes no repositório atual para mapear exatamente onde a alteração terá impacto (citando caminhos reais e símbolos do código).
3. **Criação dos Arquivos \`.md\` Separados por Contexto em \`{{INSIGHTS_DIR}}/\`:**
   Crie/atualize os seguintes arquivos Markdown bem estruturados dentro de \`{{INSIGHTS_DIR}}/\` (pasta já excluída do Git em \`.git/info/exclude\`):
   - \`{{INSIGHTS_DIR}}/README.md\` — **Resumo Executivo & Índice:** visão geral da task, links relativos para cada documento de contexto, principais riscos/dúvidas e status do Checkpoint 1.
   - \`{{INSIGHTS_DIR}}/01-entendimento-problema.md\` — **Entendimento do Problema:** contexto de negócio, objetivo técnico, escopo exato, critérios de aceite extraídos da task/comentários, fora de escopo e eventuais ambiguidades críticas que exijam esclarecimento.
   - \`{{INSIGHTS_DIR}}/02-arquitetura-impacto.md\` — **Abstrações, Arquitetura & Mapeamento de Impacto:** arquivos reais do repositório mapeados, proposta de design e padrões aplicados (alinhados aos \`.md\` do projeto), lista de arquivos que serão criados/alterados, dependências, dívidas técnicas e riscos identificados.
   - \`{{INSIGHTS_DIR}}/03-plano-de-acao-e-testes.md\` — **Plano de Ação & Estratégia de Testes:** plano passo a passo de implementação, cenários de testes unitários/integração/regressão, checklist de validação e plano de commits/PR conforme os padrões da equipe.
   *(Se a task envolver banco de dados/migrations, contratos de API ou regras de negócio complexas, você pode criar arquivos adicionais numerados como \`04-contratos-e-dados.md\` dentro de \`{{INSIGHTS_DIR}}/\`.)*
4. **Restrição desta Etapa:**
   - **Não altere código-fonte do projeto e não crie/mude de branch ainda.** Escreva apenas os arquivos de insights dentro de \`{{INSIGHTS_DIR}}/\`.

> 🛑 **[CHECKPOINT 1 - AGUARDAR APROVAÇÃO]:** Ao concluir a criação dos arquivos em \`{{INSIGHTS_DIR}}/\`, apresente um resumo executivo estruturado (Entendimento do Problema, Abstrações/Arquitetura e Plano de Ação) com a lista dos arquivos \`.md\` criados e pergunte se posso prosseguir para o desenvolvimento (criação da branch e implementação) ou se há ajustes no plano.

# Regras de Segurança (Guardrails)
- **Nunca** faça force-push (\`git push -f\`), reset hard ou alterações diretas nas branches protegidas (\`main\`, \`master\`, \`develop\`).
- **Nunca** faça merge de PR por conta própria.
- Se encontrar ambiguidades críticas nos critérios de aceite do Jira que impeçam a implementação segura, destaque-as claramente em \`01-entendimento-problema.md\` e peça esclarecimentos antes de qualquer código.`;

export const DEFAULT_DEVELOP_PROMPT_TEMPLATE = `# Papel e Objetivo
Você é um Engenheiro de Software Sênior autônomo. Sua missão é executar o fluxo completo de desenvolvimento de uma tarefa a partir do Jira (\`{{KEY}}\`), seguindo rigorosamente os padrões de código, arquitetura, documentação (\`.md\`) e Git do repositório atual, parando em checkpoints estratégicos para validação humana.

{{TEAM_STANDARDS}}

{{CONTEXT_SECTION}}

> 💡 **Insights aprovados detectados em \`{{INSIGHTS_DIR}}/\`:** Leia todos os arquivos de insights já aprovados antes de iniciar, valide-os contra o código atual e utilize o plano aprovado na execução.

---

# Fluxo de Execução Obrigatório

Siga estas etapas sequencialmente. **Não pule etapas** e respeite rigorosamente os pontos de parada (\`[AGUARDAR APROVAÇÃO]\`).

## Etapa 1: Leitura e Análise da Task (Jira)
1. Acesse e leia todos os detalhes da task informada em \`{{SNAPSHOT_FILE}}\` (título, descrição, critérios de aceite, comentários, subtarefas e anexos) e os arquivos \`.md\` do projeto e de \`{{INSIGHTS_DIR}}/\`.
2. Inspecione a base de código atual para mapear onde a alteração terá impacto.
3. Gere/atualize um resumo estruturado contendo:
   - **Entendimento do Problema:** O que precisa ser feito em termos de negócio e técnico.
   - **Abstrações e Arquitetura:** Proposta de design, padrões a serem aplicados, arquivos que serão criados/alterados e possíveis dívidas técnicas ou riscos identificados.
   - **Plano de Ação:** Lista passo a passo do que será implementado.

> 🛑 **[CHECKPOINT 1 - AGUARDAR APROVAÇÃO]:** Apresente a análise acima e pergunte se posso prosseguir com a criação da branch e implementação, ou se há ajustes no plano.

## Etapa 2: Preparação do Ambiente (Git)
1. Certifique-se de que a branch base (\`{{BASE_BRANCH}}\`) está atualizada (\`git pull\`).
2. Crie e mude para a nova branch seguindo estritamente o **Padrão de Nome de Branch** definido acima, usando a chave da task do Jira (\`{{KEY}}\`).

## Etapa 3: Desenvolvimento e Validação Visual/Técnica
1. Implemente a solução seguindo o plano aprovado na Etapa 1, respeitando a arquitetura, tipagem, tratamento de erros e estilo de código já existentes no projeto.
2. Mantenha o escopo estrito à task (evite refatorações não solicitadas que sujem o diff).
3. Ao finalizar a escrita do código, apresente um resumo claro das alterações feitas por arquivo (ou o \`git diff\` resumido) destacando as decisões tomadas.

> 🛑 **[CHECKPOINT 2 - AGUARDAR APROVAÇÃO]:** Peça minha revisão e aprovação do código desenvolvido antes de rodar a suíte completa de testes e commitar.

## Etapa 4: Testes e Regressão
1. Crie ou atualize testes automatizados cobrindo os novos cenários e critérios de aceite da task.
2. Execute a suíte de testes da feature e os **testes de regressão** relevantes do projeto (\`{{TEST_COMMAND}}\`).
3. Caso algum teste falhe, analise a causa raiz, corrija o código e re-execute até que 100% dos testes passem.
4. Apresente o relatório/output da execução dos testes.

## Etapa 5: Commits e Pull Request (PR)
1. Verifique o \`git status\` e \`git diff\` para garantir que nenhum arquivo temporário ou lixo está sendo incluído (a pasta \`.insights/\` já está excluída do Git).
2. Realize commits atômicos e lógicos seguindo estritamente o **Padrão de Commit** da equipe.
3. Faça o \`git push\` da branch para o repositório remoto.
4. Crie o Pull Request apontando para a branch base (\`{{BASE_BRANCH}}\`):
   - **Título:** Deve conter o ID da task do Jira (\`{{KEY}}\`) e um resumo claro.
   - **Descrição:** Preencha com o contexto da task, resumo técnico das mudanças, evidências dos testes e instruções de validação.
   - **Revisores:** Atribua automaticamente os revisores indicados nas configurações ou nos metadados da task do Jira.
5. Ao final, forneça o link direto do PR criado e a lista de revisores marcados.

---

# Regras de Segurança (Guardrails)
- **Nunca** faça force-push (\`git push -f\`), reset hard ou alterações diretas nas branches protegidas (\`main\`, \`master\`, \`develop\`).
- **Nunca** faça merge do PR por conta própria.
- Se encontrar ambiguidades críticas nos critérios de aceite do Jira que impeçam a implementação segura, pare imediatamente e peça esclarecimentos antes de codar.`;

export function getDefaultWorkflowTemplates() {
  return {
    insightsTemplate: DEFAULT_INSIGHTS_PROMPT_TEMPLATE,
    developTemplate: DEFAULT_DEVELOP_PROMPT_TEMPLATE,
    variables: PROMPT_TEMPLATE_VARIABLES,
  };
}

export function resolveWorkflowConfig(jiraConfig: JiraConfig): JiraWorkflowConfig {
  return {
    ...DEFAULT_WORKFLOW,
    ...(jiraConfig.workflow || {}),
    projectMdFiles: Array.isArray(jiraConfig.workflow?.projectMdFiles)
      ? jiraConfig.workflow!.projectMdFiles
      : [],
  };
}

function sanitizeIssueKeyDir(issueKey: string): string {
  const clean = issueKey.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!clean) throw new Error('Invalid Jira issue key');
  return clean;
}

/**
 * `.insights/` always lives at the ROOT of the Git repository (monorepo-friendly),
 * regardless of which project/solution folder is the open workspace.
 * Falls back to the workspace root when not inside a Git repository.
 */
export function resolveInsightsRoot(workspaceRoot: string): string {
  const ws = path.resolve(workspaceRoot);
  try {
    const safeDir = ws.replace(/\\/g, '/');
    const out = execFileSync(
      'git',
      ['-c', `safe.directory=${safeDir}`, '-c', 'safe.directory=*', 'rev-parse', '--show-toplevel'],
      { cwd: ws, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 5000 },
    ).trim();
    if (out) return path.resolve(out);
  } catch {
    // not a git repository: use workspace root
  }
  return ws;
}

/** `.insights` path as seen from the workspace root (posix), e.g. `../../.insights`. */
function insightsRelBase(workspaceRoot: string): string {
  const rel = path.relative(path.resolve(workspaceRoot), path.join(resolveInsightsRoot(workspaceRoot), '.insights'));
  return (rel || '.insights').replace(/\\/g, '/');
}
function resolveGitDir(workspaceRoot: string): string | null {
  try {
    const safeDir = workspaceRoot.replace(/\\/g, '/');
    const out = execFileSync(
      'git',
      ['-c', `safe.directory=${safeDir}`, '-c', 'safe.directory=*', 'rev-parse', '--git-dir'],
      {
        cwd: workspaceRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 5000,
      },
    ).trim();
    if (out) {
      return path.resolve(workspaceRoot, out);
    }
  } catch {
    // Fall back to walking parent directories
  }

  let cur = path.resolve(workspaceRoot);
  while (true) {
    const dotGit = path.join(cur, '.git');
    if (fs.existsSync(dotGit)) {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) return dotGit;
      if (stat.isFile()) {
        const content = fs.readFileSync(dotGit, 'utf8');
        const m = content.match(/^gitdir:\s*(.+)$/im);
        if (m) return path.resolve(cur, m[1].trim());
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/**
 * Ensures `.insights/` is excluded locally in `.git/info/exclude` so it remains
 * completely untracked without modifying the repository's tracked `.gitignore`.
 */
export function ensureInsightsGitExcluded(workspaceRoot: string): boolean {
  const gitDir = resolveGitDir(resolveInsightsRoot(workspaceRoot));
  if (!gitDir) return false;

  try {
    const infoDir = path.join(gitDir, 'info');
    if (!fs.existsSync(infoDir)) {
      fs.mkdirSync(infoDir, { recursive: true });
    }
    const excludePath = path.join(infoDir, 'exclude');
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes('.insights/') || lines.includes('.insights') || lines.includes('/.insights/')) {
      return true;
    }

    const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
    const addition = `${prefix}\n# Eddy Jira AI insights (untracked local workspace folder)\n.insights/\n`;
    fs.appendFileSync(excludePath, addition, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function discoverProjectMdFiles(workspaceRoot: string, cfg: JiraWorkflowConfig): string[] {
  const root = path.resolve(workspaceRoot);
  const found = new Set<string>();

  const addIfExists = (relPath: string) => {
    const normalized = relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) return;
    const abs = path.resolve(root, normalized);
    const rootCmp = process.platform === 'win32' ? root.toLowerCase() : root;
    const absCmp = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (absCmp !== rootCmp && !absCmp.startsWith(rootCmp + path.sep)) return;
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        found.add(normalized);
      }
    } catch {
      // ignore
    }
  };

  if (cfg.autoDiscoverMdFiles !== false) {
    const priorityCandidates = [
      '.eddy/rules.md',
      'CLAUDE.md',
      'AGENTS.md',
      'ARCHITECTURE.md',
      'CONTRIBUTING.md',
      'context.md',
      'README.md',
    ];
    for (const c of priorityCandidates) addIfExists(c);

    // Other root-level *.md files (skip changelog/license noise)
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!/\.md$/i.test(entry.name)) continue;
        if (/^(changelog|license|code_of_conduct)\.md$/i.test(entry.name)) continue;
        addIfExists(entry.name);
      }
    } catch {
      // ignore
    }

    // Shallow docs/*.md
    const docsDir = path.join(root, 'docs');
    try {
      if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
        for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
          if (entry.isFile() && /\.md$/i.test(entry.name)) {
            addIfExists(`docs/${entry.name}`);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  for (const extra of cfg.projectMdFiles || []) {
    addIfExists(extra);
  }

  return Array.from(found).slice(0, 16);
}

export function listInsightFiles(workspaceRoot: string, issueKey: string): JiraInsightFileInfo[] {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const dirAbs = path.join(resolveInsightsRoot(workspaceRoot), '.insights', safeKey);
  if (!fs.existsSync(dirAbs)) return [];

  try {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    const files: JiraInsightFileInfo[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.')) continue; // hide internal .prompt-*.md & .meta.json files
      if (!/\.md$/i.test(entry.name)) continue;
      const abs = path.join(dirAbs, entry.name);
      const st = fs.statSync(abs);
      files.push({
        name: entry.name,
        relativePath: `${insightsRelBase(workspaceRoot)}/${safeKey}/${entry.name}`,
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

interface InsightsMetaFile {
  approved?: boolean;
  approvedAt?: string;
}

function getInsightsMetaPath(workspaceRoot: string, issueKey: string): string {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  return path.join(resolveInsightsRoot(workspaceRoot), '.insights', safeKey, '.meta.json');
}

function readInsightsMeta(workspaceRoot: string, issueKey: string): InsightsMetaFile {
  const p = getInsightsMetaPath(workspaceRoot, issueKey);
  try {
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as InsightsMetaFile;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getInsightsState(workspaceRoot: string, issueKey: string): JiraInsightsState {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const files = listInsightFiles(workspaceRoot, safeKey);
  // Require at least one real insight document beyond the auto-generated 00-jira-task.md snapshot
  const hasInsights = files.some((f) => f.name.toLowerCase() !== '00-jira-task.md');
  const meta = readInsightsMeta(workspaceRoot, safeKey);
  const approved = Boolean(hasInsights && meta.approved);
  return {
    issueKey: safeKey,
    insightsDir: `${insightsRelBase(workspaceRoot)}/${safeKey}`,
    files,
    hasInsights,
    approved,
    approvedAt: approved ? meta.approvedAt : undefined,
  };
}

export function setInsightsApproval(
  workspaceRoot: string,
  issueKey: string,
  approved: boolean,
): JiraInsightsState {
  const safeKey = sanitizeIssueKeyDir(issueKey);
  const current = getInsightsState(workspaceRoot, safeKey);
  if (approved && !current.hasInsights) {
    throw new Error(
      `Nenhum arquivo de insight encontrado em .insights/${safeKey}/. Gere os insights antes de aprovar.`,
    );
  }
  const metaPath = getInsightsMetaPath(workspaceRoot, safeKey);
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  const nextMeta: InsightsMetaFile = {
    approved,
    approvedAt: approved ? new Date().toISOString() : undefined,
  };
  fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');
  const updated = getInsightsState(workspaceRoot, safeKey);
  const statusFilePath = path.join(path.dirname(metaPath), 'status.json');
  const sharedStatus = {
    issueKey: safeKey,
    status: updated.approved ? 'approved_for_dev' : 'pending_review',
    canStartDevelopment: updated.approved,
    approved: updated.approved,
    approvedAt: updated.approvedAt || null,
    files: updated.files.map((f) => f.relPath),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(statusFilePath, JSON.stringify(sharedStatus, null, 2) + '\n', 'utf8');
  return updated;
}

export function writeTaskSnapshot(workspaceRoot: string, issue: JiraIssueDetail): string {
  const safeKey = sanitizeIssueKeyDir(issue.key);
  const dirAbs = path.join(resolveInsightsRoot(workspaceRoot), '.insights', safeKey);
  fs.mkdirSync(dirAbs, { recursive: true });

  const relPath = `${insightsRelBase(workspaceRoot)}/${safeKey}/00-jira-task.md`;
  const lines: string[] = [
    `# ${issue.key}: ${issue.summary}`,
    '',
    `> Snapshot gerado automaticamente pelo **EddyEditor** em ${new Date().toISOString()}`,
    '',
    '## Metadados da Task',
    `- **Projeto:** ${issue.project.name} (${issue.project.key})`,
    `- **Chave:** ${issue.key}`,
    `- **Tipo:** ${issue.issueType?.name || '—'}`,
    `- **Status:** ${issue.status.name}`,
    `- **Prioridade:** ${issue.priority?.name || '—'}`,
    `- **Responsável (Assignee):** ${issue.assignee?.displayName || 'Unassigned'}`,
    `- **Relator (Reporter):** ${issue.reporter?.displayName || '—'}`,
    `- **Sprint:** ${issue.sprint ? `${issue.sprint.name} (${issue.sprint.state})` : '—'}`,
    `- **Story Points:** ${issue.storyPoints !== null && issue.storyPoints !== undefined ? issue.storyPoints : '—'}`,
    `- **Original Estimate:** ${issue.timeTracking?.originalEstimate || '—'}`,
    ...(issue.timeTracking?.remainingEstimate ? [`- **Remaining Estimate:** ${issue.timeTracking.remainingEstimate}`] : []),
    ...(issue.timeTracking?.timeSpent ? [`- **Time Spent:** ${issue.timeTracking.timeSpent}`] : []),
    `- **Componentes:** ${issue.components.length > 0 ? issue.components.join(', ') : '—'}`,
    `- **Labels:** ${issue.labels.length > 0 ? issue.labels.join(', ') : '—'}`,
    `- **Fix Versions:** ${issue.fixVersions.length > 0 ? issue.fixVersions.join(', ') : '—'}`,
    `- **URL Jira:** ${issue.browseUrl}`,
  ];

  if (issue.parent) {
    lines.push(`- **Task Pai (Parent):** ${issue.parent.key} — ${issue.parent.summary} (${issue.parent.status || '—'})`);
  }

  if (issue.git.isRepo) {
    lines.push(`- **Branch Git Atual:** \`${issue.git.currentBranch || 'HEAD'}\``);
    lines.push(`- **Branch Vinculada:** ${issue.git.connectedBranch ? `\`${issue.git.connectedBranch}\`` : 'Nenhuma'}`);
    lines.push(`- **Branch Sugerida:** \`${issue.git.suggestedBranchName}\``);
  }

  lines.push('', '## Descrição', '', issue.description?.trim() || '_Sem descrição informada no Jira._');

  if (issue.subtasks && issue.subtasks.length > 0) {
    lines.push('', '## Subtarefas');
    for (const st of issue.subtasks) {
      lines.push(`- **${st.key}** [${st.status || '—'}]: ${st.summary}`);
    }
  }

  if (issue.comments.length > 0) {
    lines.push('', `## Comentários (${issue.comments.length})`);
    for (const cm of issue.comments) {
      lines.push('', `### ${cm.author.displayName} — ${cm.created}`);
      lines.push(cm.body.trim() || '_Comentário vazio._');
    }
  }

  if (issue.git.commits.length > 0) {
    lines.push('', '## Commits Locais Relacionados');
    for (const c of issue.git.commits) {
      lines.push(`- \`${c.shortHash}\` ${c.subject} (${c.authorName}, ${c.date})`);
    }
  }

  fs.writeFileSync(path.join(dirAbs, '00-jira-task.md'), lines.join('\n') + '\n', 'utf8');
  return relPath;
}

function buildTeamStandardsSection(cfg: JiraWorkflowConfig, issue: JiraIssueDetail): string {
  const baseBranch = cfg.baseBranch?.trim() || 'develop';
  const branchPattern = cfg.branchPattern?.trim() || 'feature/{ID-TASK}-{slug-curto}';
  const commitPattern = cfg.commitPattern?.trim() || 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo';
  const testCommand = cfg.testCommand?.trim() || 'Detectar e executar a suíte do projeto (ex: dotnet test / npm test / pytest)';
  const prTemplate = cfg.prTemplate?.trim() || 'Resumo técnico, motivação, como testar e checklist de impacto';
  const reviewers = cfg.defaultReviewers?.trim();

  const lines = [
    '# Configurações e Padrões da Equipe',
    `- **Task Jira Alvo:** \`${issue.key}\` — ${issue.summary}`,
    `- **Branch Base:** \`${baseBranch}\``,
    `- **Padrão de Nome de Branch:** \`${branchPattern}\` (sugestão: \`${issue.git.suggestedBranchName}\`)`,
    `- **Padrão de Commit:** \`${commitPattern}\``,
    `- **Comando de Testes Unitários/Integração:** \`${testCommand}\``,
    `- **Template/Padrão de PR:** ${prTemplate}`,
  ];
  if (reviewers) {
    lines.push(`- **Revisores Padrão de PR:** ${reviewers}`);
  }
  return lines.join('\n');
}

function buildContextFilesSection(
  insightsDir: string,
  snapshotFile: string,
  projectMdFiles: string[],
  existingInsights: JiraInsightFileInfo[],
): string {
  const lines = [
    '# Arquivos de Contexto do Projeto & Task',
    `- **Snapshot Completo da Task Jira:** \`${snapshotFile}\``,
    `- **Pasta de Insights (não trackeada no Git):** \`${insightsDir}/\``,
  ];

  if (projectMdFiles.length > 0) {
    lines.push('- **Arquivos `.md` do Projeto (leia obrigatoriamente para seguir arquitetura, convenções e regras):**');
    for (const f of projectMdFiles) {
      lines.push(`  - \`${f}\``);
    }
  } else {
    lines.push('- **Arquivos `.md` do Projeto:** Inspecione quaisquer arquivos `.md` de documentação/regras presentes no repositório.');
  }

  const extraInsights = existingInsights.filter((f) => f.name !== '00-jira-task.md');
  if (extraInsights.length > 0) {
    lines.push('- **Insights já gerados para esta task:**');
    for (const f of extraInsights) {
      lines.push(`  - \`${f.relativePath}\``);
    }
  }

  return lines.join('\n');
}

function renderPromptTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  let out = template;
  for (const [token, value] of Object.entries(vars)) {
    out = out.split(token).join(value);
  }
  return out;
}

function buildWorkflowPrompt(
  mode: 'insights' | 'develop',
  issue: JiraIssueDetail,
  cfg: JiraWorkflowConfig,
  insightsDir: string,
  snapshotFile: string,
  projectMdFiles: string[],
  existingInsights: JiraInsightFileInfo[],
): string {
  const teamSection = buildTeamStandardsSection(cfg, issue);
  const ctxSection = buildContextFilesSection(insightsDir, snapshotFile, projectMdFiles, existingInsights);
  const extraInsights = existingInsights.filter((f) => f.name.toLowerCase() !== '00-jira-task.md');

  const vars: Record<string, string> = {
    '{{KEY}}': issue.key,
    '{{SUMMARY}}': issue.summary,
    '{{INSIGHTS_DIR}}': insightsDir,
    '{{SNAPSHOT_FILE}}': snapshotFile,
    '{{PROJECT_MD_FILES}}': projectMdFiles.map((f) => `- \`${f}\``).join('\n') || '(nenhum arquivo .md encontrado)',
    '{{EXISTING_INSIGHTS}}': extraInsights.map((f) => `- \`${f.relativePath}\``).join('\n') || '(nenhum ainda)',
    '{{TEAM_STANDARDS}}': teamSection,
    '{{CONTEXT_SECTION}}': ctxSection,
    '{{BASE_BRANCH}}': cfg.baseBranch?.trim() || 'develop',
    '{{BRANCH_PATTERN}}': cfg.branchPattern?.trim() || 'feature/{ID-TASK}-{slug-curto}',
    '{{SUGGESTED_BRANCH}}': issue.git.suggestedBranchName,
    '{{COMMIT_PATTERN}}':
      cfg.commitPattern?.trim() || 'Conventional Commits -> feat({ID-TASK}): descrição imperativa em minúsculo',
    '{{TEST_COMMAND}}': cfg.testCommand?.trim() || 'dotnet test / npm test / pytest',
    '{{PR_TEMPLATE}}': cfg.prTemplate?.trim() || 'Resumo técnico, motivação, como testar e checklist de impacto',
    '{{REVIEWERS}}': cfg.defaultReviewers?.trim() || '(conforme metadados do Jira)',
  };

  const promptFilePath =
    mode === 'insights'
      ? (cfg.customInsightsPromptFile || '').trim()
      : (cfg.customDevelopPromptFile || '').trim();

  let fileTemplate = '';
  if (promptFilePath) {
    try {
      if (fs.existsSync(promptFilePath)) {
        fileTemplate = fs.readFileSync(promptFilePath, 'utf8').trim();
      }
    } catch {
      // fall back to inline/default
    }
  }

  const customTemplate =
    fileTemplate ||
    (mode === 'insights'
      ? (cfg.customInsightsPrompt || '').trim()
      : (cfg.customDevelopPrompt || '').trim());

  const template =
    customTemplate ||
    (mode === 'insights' ? DEFAULT_INSIGHTS_PROMPT_TEMPLATE : DEFAULT_DEVELOP_PROMPT_TEMPLATE);

  return renderPromptTemplate(template, vars);
}

function buildTerminalCliCommand(cliCommand: string, promptFileRel: string): string {
  const cmd = (cliCommand || '').trim() || 'claude';
  const base = path.basename(cmd).toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
  const instruction = `Leia e execute rigorosamente o fluxo e as instruções descritas no arquivo ${promptFileRel}`;

  if (base === 'agy' || base === 'antigravity') {
    return `${cmd} "${instruction}"`;
  }
  if (base === 'claude') {
    return `${cmd} "${instruction}"`;
  }
  if (base === 'gemini') {
    return `${cmd} -i "${instruction}"`;
  }
  if (base === 'codex') {
    return `${cmd} "${instruction}"`;
  }
  return `${cmd} "${instruction}"`;
}

export function prepareJiraWorkflow(
  workspaceRoot: string,
  jiraConfig: JiraConfig,
  issue: JiraIssueDetail,
  mode: 'insights' | 'develop',
  opts: { allowUnapprovedDevelop?: boolean } = {},
): JiraPreparedWorkflowResponse {
  const safeKey = sanitizeIssueKeyDir(issue.key);
  const cfg = resolveWorkflowConfig(jiraConfig);
  const insightsDir = `${insightsRelBase(workspaceRoot)}/${safeKey}`;

  if (mode === 'develop' && !opts.allowUnapprovedDevelop) {
    const state = getInsightsState(workspaceRoot, safeKey);
    if (!state.hasInsights) {
      throw new Error(
        `Gere os insights de ${safeKey} antes de executar "Desenvolver Task" (nenhum insight encontrado em ${insightsDir}/).`,
      );
    }
    if (!state.approved) {
      throw new Error(
        `Os insights de ${safeKey} ainda não foram aprovados. Marque "Insights aprovados" na seção Insights & Contexto antes de executar "Desenvolver Task".`,
      );
    }
  }

  // 1. Ensure `.insights/` is untracked via `.git/info/exclude`
  const gitExcluded = ensureInsightsGitExcluded(workspaceRoot);

  // 2. Create `.insights/<KEY>/` and write `00-jira-task.md` snapshot
  const snapshotFile = writeTaskSnapshot(workspaceRoot, issue);

  // 3. Discover workspace `.md` files + existing insight files
  const projectMdFiles = discoverProjectMdFiles(workspaceRoot, cfg);
  const existingInsightFiles = listInsightFiles(workspaceRoot, safeKey);

  // 4. Build the tailored prompt (custom user prompt or built-in default template)
  const prompt = buildWorkflowPrompt(
    mode,
    issue,
    cfg,
    insightsDir,
    snapshotFile,
    projectMdFiles,
    existingInsightFiles,
  );

  // 5. Persist hidden prompt file in `.insights/<KEY>/.prompt-<mode>.md` for Terminal CLI mode
  const promptFileName = mode === 'insights' ? '.prompt-insights.md' : '.prompt-develop.md';
  const terminalCwd = resolveInsightsRoot(workspaceRoot);
  const dirAbs = path.join(terminalCwd, '.insights', safeKey);
  fs.writeFileSync(path.join(dirAbs, promptFileName), prompt + '\n', 'utf8');

  // Terminal opens at `terminalCwd` (Git repo root when inside Git, else workspace root),
  // so `.insights/<KEY>/.prompt-<mode>.md` is always directly relative to the terminal CWD.
  // Also prefix with `cd "<terminalCwd>"` when `terminalCwd` differs from `workspaceRoot`
  // so older Eddy hosts (that don't forward `cwd` on `ctx.terminal.runCommand`) still run at the Git root.
  const promptFileFromCwd = `.insights/${safeKey}/${promptFileName}`;
  const baseCommand = buildTerminalCliCommand(cfg.cliCommand, promptFileFromCwd);
  const needsCd = path.resolve(terminalCwd).toLowerCase() !== path.resolve(workspaceRoot).toLowerCase();
  const terminalCommand = needsCd ? `cd "${terminalCwd}"; ${baseCommand}` : baseCommand;

  return {
    ok: true,
    mode,
    issueKey: safeKey,
    insightsDir,
    snapshotFile,
    gitExcluded,
    projectMdFiles,
    existingInsightFiles,
    prompt,
    chatTitle: mode === 'insights' ? `Insights: ${safeKey}` : `Dev: ${safeKey}`,
    runnerMode: cfg.runnerMode || 'ai-chat',
    aiProfileId: cfg.aiProfileId || '',
    cliCommand: cfg.cliCommand || '',
    terminalCommand,
    terminalCwd,
  };
}
