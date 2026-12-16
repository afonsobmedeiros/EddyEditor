import fs from 'node:fs';
import path from 'node:path';
import type {
  PluginCreateRequest,
  PluginManifest,
  PluginScaffoldTemplate,
} from '../../shared/pluginTypes.js';

export const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9-_]{1,63}$/;

export function normalizePluginId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function validatePluginId(id: string): void {
  if (!PLUGIN_ID_REGEX.test(id)) {
    throw new Error(
      `Invalid plugin ID "${id}". Use 2–64 lowercase letters, digits, hyphens or underscores (e.g. "my-plugin").`,
    );
  }
}

export interface ScaffoldResult {
  manifest: PluginManifest;
  dir: string;
  files: string[];
}

export function createPluginScaffold(
  req: PluginCreateRequest,
  targetDir: string,
): ScaffoldResult {
  const id = normalizePluginId(req.id);
  validatePluginId(id);

  const name = (req.name || '').trim() || id
    .split(/[-_]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  const description = (req.description || '').trim() || `Custom Eddy plugin: ${name}`;
  const author = (req.author || '').trim() || 'Eddy Developer';
  const template: PluginScaffoldTemplate =
    req.template === 'ui' || req.template === 'cli' ? req.template : 'full';
  const cliCmd = normalizePluginId(req.cliCommand || id);

  if (fs.existsSync(targetDir)) {
    const existing = fs.readdirSync(targetDir);
    if (existing.length > 0) {
      throw new Error(`Target plugin directory already exists and is not empty: ${targetDir}`);
    }
  }

  const includeServer = template === 'full' || template === 'cli';
  const includeUi = template === 'full' || template === 'ui';
  const includeCli = template === 'full' || template === 'cli';

  const manifest: PluginManifest = {
    id,
    name,
    version: '0.1.0',
    description,
    author,
    icon: 'puzzle',
    main: {
      ...(includeServer ? { server: 'server.mjs' } : {}),
      ...(includeUi ? { client: 'client.js', styles: 'styles.css' } : {}),
      ...(includeCli ? { cli: 'cli.mjs' } : {}),
    },
    contributes: {
      ...(includeUi
        ? {
            sidebarTabs: [{ id: `${id}-panel`, title: name, icon: 'puzzle' }],
            commands: [
              {
                id: `${id}.openView`,
                title: `${name}: Open View`,
                subtitle: `Open custom view tab from ${name}`,
              },
            ],
            statusBarItems: [
              {
                id: `${id}-status`,
                text: name,
                title: `Open ${name} view`,
                align: 'right',
                command: `${id}.openView`,
              },
            ],
          }
        : {}),
      ...(includeCli
        ? {
            cliCommands: [
              {
                name: cliCmd,
                description: `Run ${name} CLI command`,
              },
            ],
          }
        : {}),
      settings: [
        {
          key: 'greeting',
          label: 'Greeting Message',
          type: 'string',
          default: `Hello from ${name}!`,
          description: 'Sample configuration field stored in config.json.',
          placeholder: 'Hello from Eddy!',
        },
        {
          key: 'apiToken',
          label: 'API Token (Encrypted)',
          type: 'secret',
          description: 'Stored encrypted with AES-256-GCM + DPAPI in ~/.eddy/secrets.json (never in config.json).',
          placeholder: 'Enter secret token...',
        },
      ],
    },
    permissions: [
      ...(includeUi ? ['ui:sidebar', 'ui:view', 'ui:statusbar', 'editor:read'] : []),
      ...(includeServer ? ['server:routes', 'secrets'] : []),
      ...(includeCli ? ['cli:command'] : []),
    ],
  };

  fs.mkdirSync(targetDir, { recursive: true });
  const files: string[] = [];

  const write = (relPath: string, content: string) => {
    const abs = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    files.push(relPath);
  };

  write('eddy-plugin.json', JSON.stringify(manifest, null, 2) + '\n');

  if (includeServer) {
    write(
      'server.mjs',
      `// Backend ESM entry for Eddy plugin "${id}"
// Exports: activate(ctx), deactivate()

export async function activate(ctx) {
  ctx.log('Activated backend for ' + ctx.manifest.name);

  ctx.registerRoute('GET', '/ping', async () => {
    const cfg = ctx.getConfig();
    const secretKeys = ctx.secrets.listKeys();
    return {
      ok: true,
      pluginId: ctx.pluginId,
      version: ctx.manifest.version,
      workspaceRoot: ctx.workspaceRoot,
      greeting: cfg.greeting || 'Hello!',
      hasApiToken: secretKeys.includes('apiToken'),
      timestamp: new Date().toISOString(),
    };
  });

  ctx.registerRoute('POST', '/echo', async ({ body }) => {
    const message = String(body?.message || '');
    ctx.broadcast('echo', { message, at: new Date().toISOString() });
    return { ok: true, echoed: message };
  });
}

export async function deactivate() {
  // Clean up timers, connections, or child processes here
}
`,
    );
  }

  if (includeUi) {
    write(
      'styles.css',
      `/* Scoped styles for Eddy plugin "${id}" */
.eddy-plg-${id}-root {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12.5px;
  color: var(--fg);
}

.eddy-plg-${id}-card {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.eddy-plg-${id}-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--fg);
}

.eddy-plg-${id}-output {
  font-family: var(--font-mono);
  font-size: 11.5px;
  background: var(--bg-editor);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--fg-muted);
}

.eddy-plg-${id}-view {
  padding: 24px 28px;
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
`,
    );

    write(
      'client.js',
      `// Frontend ESM entry for Eddy plugin "${id}"
// Exports: activate(ctx), deactivate()

export function activate(ctx) {
  const openCustomView = () => {
    ctx.ui.openViewTab({
      id: '${id}:main',
      title: '${name.replace(/'/g, "\\'")}',
      icon: 'puzzle',
      render: (container) => {
        const activeFile = ctx.editor.getActiveFile();
        container.innerHTML = \`
          <div class="eddy-plg-${id}-view">
            <h2 style="margin:0;font-size:18px">${name.replace(/</g, '&lt;')} <span style="font-size:12px;color:var(--fg-muted)">v\${ctx.manifest.version}</span></h2>
            <p style="margin:0;color:var(--fg-muted)">${description.replace(/</g, '&lt;')}</p>
            <div class="eddy-plg-${id}-card">
              <div class="eddy-plg-${id}-title">Workspace &amp; Editor Context</div>
              <div class="eddy-plg-${id}-output">Workspace: \${ctx.workspaceRoot}
Active file: \${activeFile ? activeFile.path : '(none)'}
Greeting setting: \${String(ctx.config.greeting || '')}</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${includeServer ? `<button type="button" class="btn btn-primary" id="plg-${id}-ping-btn">Ping Backend Route</button>` : ''}
                <button type="button" class="btn" id="plg-${id}-notify-btn">Show Toast Notification</button>
              </div>
              <pre class="eddy-plg-${id}-output" id="plg-${id}-view-out" style="display:none"></pre>
            </div>
          </div>
        \`;

        container.querySelector('#plg-${id}-notify-btn')?.addEventListener('click', () => {
          ctx.ui.notify(String(ctx.config.greeting || 'Hello from ${name.replace(/'/g, "\\'")}!'));
        });

        ${
          includeServer
            ? `container.querySelector('#plg-${id}-ping-btn')?.addEventListener('click', async () => {
          const out = container.querySelector('#plg-${id}-view-out');
          try {
            const data = await ctx.api.fetch('/ping');
            if (out) {
              out.style.display = 'block';
              out.textContent = JSON.stringify(data, null, 2);
            }
          } catch (err) {
            ctx.ui.notify('Plugin ping failed: ' + err.message);
          }
        });`
            : ''
        }
      },
    });
  };

  // Register Command Palette entry
  ctx.ui.registerCommand({
    id: '${id}.openView',
    title: '${name.replace(/'/g, "\\'")}: Open View',
    subtitle: 'Open custom view tab from ${name.replace(/'/g, "\\'")}',
    run: openCustomView,
  });

  // Register Status Bar item
  ctx.ui.registerStatusBarItem({
    id: '${id}-status',
    text: '${name.replace(/'/g, "\\'")}',
    title: 'Click to open ${name.replace(/'/g, "\\'")} view',
    align: 'right',
    onClick: openCustomView,
  });

  // Register Sidebar Tab
  ctx.ui.registerSidebarTab({
    id: '${id}-panel',
    title: '${name.replace(/'/g, "\\'")}',
    icon: 'puzzle',
    render: (container) => {
      container.innerHTML = \`
        <div class="eddy-plg-${id}-root">
          <div class="eddy-plg-${id}-card">
            <div class="eddy-plg-${id}-title">${name.replace(/</g, '&lt;')}</div>
            <div style="color:var(--fg-muted);line-height:1.45">${description.replace(/</g, '&lt;')}</div>
            <button type="button" class="btn btn-primary" id="plg-${id}-sb-open">Open Custom View</button>
            ${includeServer ? `<button type="button" class="btn" id="plg-${id}-sb-ping">Test Backend API</button>` : ''}
            <div class="eddy-plg-${id}-output" id="plg-${id}-sb-log">Ready.</div>
          </div>
        </div>
      \`;

      const logEl = container.querySelector('#plg-${id}-sb-log');
      container.querySelector('#plg-${id}-sb-open')?.addEventListener('click', openCustomView);
      ${
        includeServer
          ? `container.querySelector('#plg-${id}-sb-ping')?.addEventListener('click', async () => {
        try {
          const data = await ctx.api.fetch('/ping');
          if (logEl) logEl.textContent = JSON.stringify(data, null, 2);
        } catch (err) {
          if (logEl) logEl.textContent = 'Error: ' + err.message;
        }
      });`
          : ''
      }
    },
  });
}

export function deactivate() {
  // Eddy automatically disposes registered UI elements, listeners, and styles
}
`,
    );
  }

  if (includeCli) {
    write(
      'cli.mjs',
      `// CLI ESM entry for Eddy plugin "${id}"
// Run via: eddy ${cliCmd} [args...]

export async function run(ctx) {
  const cfg = ctx.getConfig();
  const hasToken = ctx.secrets.listKeys().includes('apiToken');
  if (ctx.args.includes('--json')) {
    console.log(JSON.stringify({
      ok: true,
      pluginId: ctx.pluginId,
      command: '${cliCmd}',
      args: ctx.args,
      workspaceRoot: ctx.workspaceRoot,
      greeting: cfg.greeting || 'Hello!',
      hasApiToken: hasToken,
    }, null, 2));
    return 0;
  }

  console.log(\`[\${ctx.manifest.name} v\${ctx.manifest.version}] \${cfg.greeting || 'Hello!'}\`);
  console.log(\`Workspace : \${ctx.workspaceRoot}\`);
  console.log(\`Args      : \${ctx.args.join(' ') || '(none)'}\`);
  console.log(\`API Token : \${hasToken ? 'configured (encrypted)' : 'not set'}\`);
  return 0;
}
`,
    );
  }

  write(
    'README.md',
    `# ${name} (\`${id}\`)

${description}

## Structure
${files.map((f) => `- \`${f}\``).join('\n')}

## Development
- Edit files directly in this folder and click **Reload All** in **Settings → Plugins** to hot-reload.
${includeCli ? `- Test the CLI command: \`eddy ${cliCmd} --json\`\n` : ''}${includeServer ? `- Test the backend route: \`GET /api/plugins/run/${id}/ping\`\n` : ''}- Manage via CLI:
  - \`eddy plugin list\`
  - \`eddy plugin info ${id}\`
  - \`eddy plugin disable ${id}\` / \`eddy plugin enable ${id}\`
  - \`eddy plugin remove ${id}\`
`,
  );

  return { manifest, dir: targetDir, files };
}
