import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ActiveInstanceInfo {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export function getActiveInstancePath(): string {
  return path.join(os.homedir(), '.eddy', 'active-instance.json');
}

export function writeActiveInstance(info: ActiveInstanceInfo, filePath = getActiveInstancePath()): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(info, null, 2) + '\n', 'utf8');
  } catch {
    // non-fatal
  }
}

export function clearActiveInstance(pid = process.pid, filePath = getActiveInstancePath()): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ActiveInstanceInfo>;
    if (raw.pid === pid) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore
  }
}

export function readActiveInstance(filePath = getActiveInstancePath()): ActiveInstanceInfo | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ActiveInstanceInfo>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.port === 'number' &&
      typeof parsed.token === 'string' &&
      parsed.port > 0
    ) {
      return {
        pid: parsed.pid,
        port: parsed.port,
        token: parsed.token,
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
      };
    }
  } catch {
    // ignore corrupt file
  }
  return null;
}

/**
 * Attempts to delegate opening a single file to an already-running Eddy instance
 * so double-clicking files in Windows Explorer opens them instantly in a new tab.
 */
export async function tryOpenFileInRunningInstance(
  absFilePath: string,
  filePath = getActiveInstancePath(),
): Promise<boolean> {
  const inst = readActiveInstance(filePath);
  if (!inst) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://127.0.0.1:${inst.port}/api/instance/open-file`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Eddy-Token': inst.token,
      },
      body: JSON.stringify({ filePath: path.resolve(absFilePath) }),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
