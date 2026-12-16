import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function buildJiraPlugin() {
  const dir = path.join(ROOT, 'plugins', 'eddy-plugin-jira');
  const common = {
    bundle: true,
    format: 'esm',
    logLevel: 'info',
  };

  await Promise.all([
    esbuild.build({
      ...common,
      platform: 'node',
      target: 'node20',
      entryPoints: [path.join(dir, 'src', 'serverEntry.ts')],
      outfile: path.join(dir, 'server.mjs'),
    }),
    esbuild.build({
      ...common,
      platform: 'node',
      target: 'node20',
      entryPoints: [path.join(dir, 'src', 'cliEntry.ts')],
      outfile: path.join(dir, 'cli.mjs'),
    }),
    esbuild.build({
      ...common,
      platform: 'browser',
      target: 'es2022',
      entryPoints: [path.join(dir, 'src', 'clientEntry.ts')],
      outfile: path.join(dir, 'client.js'),
    }),
  ]);

  console.log('[build-plugins] Built plugins/eddy-plugin-jira/{server.mjs, cli.mjs, client.js}');
}

buildJiraPlugin().catch((err) => {
  console.error('[build-plugins] Failed:', err);
  process.exit(1);
});
