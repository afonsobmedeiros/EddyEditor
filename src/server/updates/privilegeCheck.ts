import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PrivilegeCheckResult } from '../../shared/updateTypes.js';

/**
 * Checks if the current process already holds administrator/root privileges.
 * Covers both "Run as Administrator" via shortcut and elevated CLI terminals.
 */
export function isProcessElevated(): boolean {
  if (process.platform === 'win32') {
    try {
      execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }
  return typeof process.getuid === 'function' ? process.getuid() === 0 : false;
}

/**
 * Tests real write access to a directory by creating and immediately deleting a temp probe file.
 */
export function isDirectoryWritable(dirPath: string): boolean {
  try {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved)) {
      return isDirectoryWritable(path.dirname(resolved));
    }
    const probe = path.join(resolved, `.eddy-write-probe-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Evaluates whether an update targeting `targetDirs` requires elevation.
 * If the process is already elevated, `canProceedDirectly` is true (never re-prompts).
 */
export function checkUpdatePrivileges(targetDirs: string[]): PrivilegeCheckResult {
  const uniqueDirs = [...new Set(targetDirs.map((d) => path.resolve(d)))];
  const unwritableDirs = uniqueDirs.filter((d) => !isDirectoryWritable(d));
  const requiresElevation = unwritableDirs.length > 0;
  const isAlreadyElevated = isProcessElevated();

  return {
    requiresElevation,
    isAlreadyElevated,
    canProceedDirectly: !requiresElevation || isAlreadyElevated,
    unwritableDirs,
  };
}
