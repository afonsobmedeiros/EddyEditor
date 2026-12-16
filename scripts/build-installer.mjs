import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const STAGE_DIR = path.join(ROOT, 'build-stage');
const RELEASE_DIR = path.join(ROOT, 'release');
const ISS_PATH = path.join(ROOT, 'installer', 'eddy.iss');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

function findIscc() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Inno Setup 6', 'ISCC.exe'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error(
    'Inno Setup 6 (ISCC.exe) not found. Install it via: winget install JRSoftware.InnoSetup',
  );
}

function copyDir(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

/**
 * Collects runtime server dependencies + their transitive dependencies from node_modules
 * without copying frontend build-time packages (vite, codemirror, mermaid, typescript, etc.).
 */
function collectRuntimePackages(rootDeps) {
  const visited = new Set();
  const queue = [...rootDeps];

  while (queue.length > 0) {
    const depName = queue.shift();
    if (!depName || visited.has(depName)) continue;

    const depDir = path.join(ROOT, 'node_modules', ...depName.split('/'));
    if (!fs.existsSync(depDir)) continue;

    visited.add(depName);

    const depPkgPath = path.join(depDir, 'package.json');
    if (fs.existsSync(depPkgPath)) {
      const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf8'));
      const nextDeps = [
        ...Object.keys(depPkg.dependencies || {}),
        ...Object.keys(depPkg.optionalDependencies || {}),
      ];
      for (const next of nextDeps) {
        if (!visited.has(next)) {
          queue.push(next);
        }
      }
    }
  }

  return [...visited];
}

function main() {
  const portableOnly = process.argv.includes('--portable');
  const iscc = portableOnly ? null : findIscc();
  if (iscc) console.log(`[installer] Using ISCC: ${iscc}`);
  console.log(`[installer] Mode: ${portableOnly ? 'portable ZIP' : 'Inno Setup 6 (.exe)'}`);
  console.log(`[installer] Version: ${VERSION}`);

  const distServerCli = path.join(ROOT, 'dist', 'server', 'cli.js');
  const distPublicIndex = path.join(ROOT, 'dist', 'public', 'index.html');
  if (!fs.existsSync(distServerCli) || !fs.existsSync(distPublicIndex)) {
    throw new Error('dist/ is missing. Run "npm run build" first.');
  }

  // Clean staging dir
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  // 1. Copy compiled dist/
  console.log('[installer] Staging dist/ ...');
  copyDir(path.join(ROOT, 'dist'), path.join(STAGE_DIR, 'dist'));

  // 2. Copy brand icon assets
  console.log('[installer] Staging assets/ ...');
  fs.mkdirSync(path.join(STAGE_DIR, 'assets'), { recursive: true });
  for (const assetName of ['eddy.ico', 'eddy.svg', 'eddy-256.png']) {
    const src = path.join(ROOT, 'assets', assetName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(STAGE_DIR, 'assets', assetName));
    }
  }

  // 3. Write minimal runtime package.json (ESM module declaration)
  const runtimePkg = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    type: 'module',
    bin: pkg.bin,
  };
  fs.writeFileSync(
    path.join(STAGE_DIR, 'package.json'),
    JSON.stringify(runtimePkg, null, 2) + '\n',
    'utf8',
  );

  // 4. Copy bundled standalone node.exe runtime so users don't need Node.js installed
  console.log(`[installer] Bundling Node.js runtime (${process.version}) ...`);
  const runtimeDir = path.join(STAGE_DIR, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(runtimeDir, 'node.exe'));

  // 5. Copy minimal server runtime node_modules (only what dist/server imports)
  const serverDeps = ['@lydell/node-pty', 'chokidar', 'ignore', 'ws'];
  const allPackages = collectRuntimePackages(serverDeps);
  console.log(`[installer] Staging ${allPackages.length} server runtime packages:`, allPackages.join(', '));

  for (const pkgName of allPackages) {
    const src = path.join(ROOT, 'node_modules', ...pkgName.split('/'));
    const dest = path.join(STAGE_DIR, 'node_modules', ...pkgName.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    copyDir(src, dest);
  }

  // 6. Create bin/ CLI shims (Windows CMD/PowerShell + Git Bash/MSYS2)
  const binDir = path.join(STAGE_DIR, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  fs.writeFileSync(
    path.join(binDir, 'eddy.cmd'),
    '@echo off\r\nsetlocal\r\n"%~dp0..\\runtime\\node.exe" "%~dp0..\\dist\\server\\cli.js" %*\r\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(binDir, 'eddy'),
    '#!/bin/sh\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$DIR/../runtime/node.exe" "$DIR/../dist/server/cli.js" "$@"\n',
    'utf8',
  );

  // Silent Windows GUI launcher for Desktop / Start Menu shortcuts (opens Welcome Screen with no console window)
  fs.writeFileSync(
    path.join(binDir, 'eddy-welcome.vbs'),
    [
      'Set fso = CreateObject("Scripting.FileSystemObject")',
      'Set WshShell = CreateObject("WScript.Shell")',
      'binDir = fso.GetParentFolderName(WScript.ScriptFullName)',
      'appDir = fso.GetParentFolderName(binDir)',
      'nodeExe = appDir & "\\runtime\\node.exe"',
      'cliJs = appDir & "\\dist\\server\\cli.js"',
      'cmd = """" & nodeExe & """ """ & cliJs & """ --welcome"',
      'WshShell.Run cmd, 0, False',
      '',
    ].join('\r\n'),
    'utf8',
  );

  // Silent Windows GUI launcher for Explorer context menu ("Open with Eddy") — opens a file or folder with no console window
  fs.writeFileSync(
    path.join(binDir, 'eddy-open.vbs'),
    [
      'Set fso = CreateObject("Scripting.FileSystemObject")',
      'Set WshShell = CreateObject("WScript.Shell")',
      'binDir = fso.GetParentFolderName(WScript.ScriptFullName)',
      'appDir = fso.GetParentFolderName(binDir)',
      'nodeExe = appDir & "\\runtime\\node.exe"',
      'cliJs = appDir & "\\dist\\server\\cli.js"',
      'If WScript.Arguments.Count > 0 Then',
      '  target = WScript.Arguments(0)',
      '  cmd = """" & nodeExe & """ """ & cliJs & """ """ & target & """"',
      'Else',
      '  cmd = """" & nodeExe & """ """ & cliJs & """ --welcome"',
      'End If',
      'WshShell.Run cmd, 0, False',
      '',
    ].join('\r\n'),
    'utf8',
  );

  const buildAll = process.argv.includes('--all');
  if (portableOnly || buildAll) {
    const outZip = path.join(RELEASE_DIR, `Eddy-${VERSION}-Windows-x64-Portable.zip`);
    fs.rmSync(outZip, { force: true });
    console.log('[installer] Creating standalone portable ZIP archive ...');
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${STAGE_DIR}\\*' -DestinationPath '${outZip}' -Force`,
      ],
      { cwd: ROOT, stdio: 'inherit' },
    );
    if (!fs.existsSync(outZip)) {
      throw new Error(`Expected portable archive not found at: ${outZip}`);
    }
    const sizeMb = (fs.statSync(outZip).size / (1024 * 1024)).toFixed(2);
    console.log(`[installer] SUCCESS: ${outZip} (${sizeMb} MB)`);
  }
  if (!portableOnly) {
    // 7. Compile Inno Setup installer
    console.log('[installer] Compiling Windows installer with Inno Setup 6 ...');
    execFileSync(iscc, [`/DMyAppVersion=${VERSION}`, ISS_PATH], {
      cwd: ROOT,
      stdio: 'inherit',
    });

    const outExe = path.join(RELEASE_DIR, `Eddy-Setup-${VERSION}.exe`);
    if (!fs.existsSync(outExe)) {
      throw new Error(`Expected installer not found at: ${outExe}`);
    }

    const sizeMb = (fs.statSync(outExe).size / (1024 * 1024)).toFixed(2);
    console.log(`[installer] SUCCESS: ${outExe} (${sizeMb} MB)`);
  }

  // Clean staging folder
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
}

main();
