import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const STAGE_ROOT = path.join(ROOT, 'build-deb-stage');
const RELEASE_DIR = path.join(ROOT, 'release');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

function mapDebianArch(nodeArch) {
  switch (nodeArch) {
    case 'x64':
      return 'amd64';
    case 'arm64':
      return 'arm64';
    case 'arm':
      return 'armhf';
    case 'ia32':
      return 'i386';
    default:
      return nodeArch;
  }
}

function toDebianVersion(semver) {
  // Debian sorts '~' before release (e.g. 0.4.0~beta.1 < 0.4.0)
  return semver.replace(/-/g, '~');
}

function copyDir(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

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
        if (!visited.has(next)) queue.push(next);
      }
    }
  }

  return [...visited];
}

function computeDirSizeKb(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  }
  return Math.max(1, Math.ceil(total / 1024));
}

function isDynamicallyLinkedLibnode(nodeBin) {
  try {
    const out = execFileSync('ldd', [nodeBin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return /libnode\.so/i.test(out);
  } catch {
    return false;
  }
}

function resolveStandaloneNodeBinary() {
  if (!isDynamicallyLinkedLibnode(process.execPath)) {
    return process.execPath;
  }

  // Distro-packaged /usr/bin/node links dynamically against libnode.so.*, which would break on other machines.
  // Download and cache the official standalone Linux Node.js binary matching process.version and process.arch.
  const nodeArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const ver = process.version;
  const cacheDir = path.join(ROOT, '.cache', 'node-linux', `${ver}-${nodeArch}`);
  const cachedBin = path.join(cacheDir, 'node');
  if (fs.existsSync(cachedBin)) {
    return cachedBin;
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const tarballName = `node-${ver}-linux-${nodeArch}.tar.xz`;
  const tarballPath = path.join(cacheDir, tarballName);
  const url = `https://nodejs.org/dist/${ver}/${tarballName}`;
  console.log(`[build-deb] Host node (${process.execPath}) links dynamically to libnode.so; downloading standalone ${url} ...`);
  execFileSync('curl', ['-fsSL', '-o', tarballPath, url], { stdio: 'inherit' });
  execFileSync('tar', ['-xJf', tarballPath, '-C', cacheDir, '--strip-components=2', `node-${ver}-linux-${nodeArch}/bin/node`], {
    stdio: 'inherit',
  });
  fs.rmSync(tarballPath, { force: true });
  fs.chmodSync(cachedBin, 0o755);
  return cachedBin;
}

function main() {
  if (process.platform !== 'linux') {
    throw new Error(
      `build-deb.mjs must run on Linux (with dpkg-deb) so native node & node-pty binaries match Linux. Current platform: ${process.platform}`,
    );
  }

  const distServerCli = path.join(ROOT, 'dist', 'server', 'cli.js');
  const distPublicIndex = path.join(ROOT, 'dist', 'public', 'index.html');
  if (!fs.existsSync(distServerCli) || !fs.existsSync(distPublicIndex)) {
    throw new Error('dist/ is missing. Run "npm run build" first.');
  }

  const debArch = mapDebianArch(process.arch);
  const debVersion = toDebianVersion(VERSION);
  const appDir = path.join(STAGE_ROOT, 'opt', 'eddy');
  const usrBinDir = path.join(STAGE_ROOT, 'usr', 'bin');
  const appsDir = path.join(STAGE_ROOT, 'usr', 'share', 'applications');
  const iconsDir = path.join(STAGE_ROOT, 'usr', 'share', 'icons', 'hicolor', '256x256', 'apps');
  const debianDir = path.join(STAGE_ROOT, 'DEBIAN');

  fs.rmSync(STAGE_ROOT, { recursive: true, force: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(usrBinDir, { recursive: true });
  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.mkdirSync(debianDir, { recursive: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  console.log(`[build-deb] Building eddy_${debVersion}_${debArch}.deb (Node.js ${process.version} embedded) ...`);

  // 1. Copy compiled dist/
  copyDir(path.join(ROOT, 'dist'), path.join(appDir, 'dist'));

  // 2. Copy brand icons
  const appAssetsDir = path.join(appDir, 'assets');
  fs.mkdirSync(appAssetsDir, { recursive: true });
  for (const assetName of ['eddy.svg', 'eddy-256.png']) {
    const src = path.join(ROOT, 'assets', assetName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(appAssetsDir, assetName));
    }
  }
  const pngIcon = path.join(ROOT, 'assets', 'eddy-256.png');
  if (fs.existsSync(pngIcon)) {
    fs.copyFileSync(pngIcon, path.join(iconsDir, 'eddy.png'));
  }

  // 3. Minimal runtime package.json
  fs.writeFileSync(
    path.join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: pkg.name,
        version: pkg.version,
        description: pkg.description,
        type: 'module',
        bin: pkg.bin,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // 4. Embed standalone Linux Node.js runtime (self-contained package)
  const runtimeDir = path.join(appDir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const targetNode = path.join(runtimeDir, 'node');
  const standaloneNode = resolveStandaloneNodeBinary();
  fs.copyFileSync(standaloneNode, targetNode);
  fs.chmodSync(targetNode, 0o755);

  // 5. Copy minimal server runtime node_modules (skipping Windows-only optional binaries)
  const serverDeps = ['@lydell/node-pty', 'chokidar', 'ignore', 'ws'];
  const allPackages = collectRuntimePackages(serverDeps).filter((name) => !name.includes('win32'));
  console.log(`[build-deb] Staging ${allPackages.length} server runtime packages:`, allPackages.join(', '));
  for (const pkgName of allPackages) {
    const src = path.join(ROOT, 'node_modules', ...pkgName.split('/'));
    const dest = path.join(appDir, 'node_modules', ...pkgName.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    copyDir(src, dest);
  }

  // 6. Create /opt/eddy/bin/eddy launcher + /usr/bin/eddy symlink (available in PATH for all shells without touching .bashrc)
  const appBinDir = path.join(appDir, 'bin');
  fs.mkdirSync(appBinDir, { recursive: true });
  const launcherPath = path.join(appBinDir, 'eddy');
  fs.writeFileSync(
    launcherPath,
    '#!/bin/sh\nexec "/opt/eddy/runtime/node" "/opt/eddy/dist/server/cli.js" "$@"\n',
    'utf8',
  );
  fs.chmodSync(launcherPath, 0o755);
  fs.symlinkSync('/opt/eddy/bin/eddy', path.join(usrBinDir, 'eddy'));

  // 7. Desktop entry (.desktop) for application launcher and "Open with Eddy"
  fs.writeFileSync(
    path.join(appsDir, 'eddy.desktop'),
    [
      '[Desktop Entry]',
      'Name=Eddy',
      'Comment=Lightweight web-based code editor',
      'GenericName=Code Editor',
      'Exec=/usr/bin/eddy %F',
      'Icon=eddy',
      'Terminal=false',
      'Type=Application',
      'Categories=Development;TextEditor;IDE;',
      'MimeType=text/plain;inode/directory;',
      'StartupNotify=true',
      '',
    ].join('\n'),
    'utf8',
  );

  // 8. DEBIAN/control (OS-optional tools in Recommends/Suggests, never mandatory Depends)
  const installedSize = computeDirSizeKb(STAGE_ROOT);
  fs.writeFileSync(
    path.join(debianDir, 'control'),
    [
      'Package: eddy',
      `Version: ${debVersion}`,
      'Section: editors',
      'Priority: optional',
      `Architecture: ${debArch}`,
      `Installed-Size: ${installedSize}`,
      'Maintainer: Afonso B. Medeiros <afonsobmedeiros@users.noreply.github.com>',
      'Homepage: https://afonsobmedeiros.github.io/EddyEditor/',
      'Recommends: git, xdg-utils, libsecret-tools, unzip',
      'Suggests: zenity | kdialog',
      'Description: Eddy — Lightweight code editor',
      ' Fast, lightweight, zero-telemetry code editor with integrated terminal,',
      ' Git diff viewer, LSP/DAP support, AI chat and full-stack plugins.',
      ' Ships with an embedded Node.js runtime and installs the `eddy` CLI into /usr/bin.',
      '',
    ].join('\n'),
    'utf8',
  );

  // 9. postinst / postrm to refresh desktop database cleanly (non-fatal on headless systems)
  const postinstPath = path.join(debianDir, 'postinst');
  fs.writeFileSync(
    postinstPath,
    [
      '#!/bin/sh',
      'set -e',
      'if command -v update-desktop-database >/dev/null 2>&1; then',
      '  update-desktop-database -q /usr/share/applications || true',
      'fi',
      'if command -v gtk-update-icon-cache >/dev/null 2>&1; then',
      '  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.chmodSync(postinstPath, 0o755);

  const postrmPath = path.join(debianDir, 'postrm');
  fs.writeFileSync(
    postrmPath,
    [
      '#!/bin/sh',
      'set -e',
      'if command -v update-desktop-database >/dev/null 2>&1; then',
      '  update-desktop-database -q /usr/share/applications || true',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.chmodSync(postrmPath, 0o755);

  // 10. Build .deb with dpkg-deb
  const outDeb = path.join(RELEASE_DIR, `eddy_${debVersion}_${debArch}.deb`);
  fs.rmSync(outDeb, { force: true });
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', STAGE_ROOT, outDeb], {
    cwd: ROOT,
    stdio: 'inherit',
  });

  const sizeMb = (fs.statSync(outDeb).size / (1024 * 1024)).toFixed(2);
  console.log(`[build-deb] SUCCESS: ${outDeb} (${sizeMb} MB)`);

  fs.rmSync(STAGE_ROOT, { recursive: true, force: true });
}

main();
