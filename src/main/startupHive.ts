import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { HiveProbe } from '../shared/hiveAtStartup';

/**
 * t-560: is this folder a hive the app can open at startup? Read-only: it creates nothing.
 *
 * For the CURRENT home, index.ts calls this in whenReady BEFORE bootstrapHiveServices,
 * because ensureHive() recreates a deleted hive (agents/, registry.json, board.md…) and
 * after that an empty, rebuilt hive would look fine. A hive is a folder that holds
 * hive/registry.json (hive.ts root() = <home>/hive; ensureHive writes the registry on
 * the first bootstrap), so a folder that never ran as a hive is 'not-a-hive'.
 */
export function probeHive(home: string | null | undefined): HiveProbe | null {
  if (typeof home !== 'string' || !home.trim()) return null;
  if (!isAbsolute(home)) return { home, ok: false, reason: 'not-absolute' };
  let isDir: boolean;
  try { isDir = statSync(home).isDirectory(); } catch { return { home, ok: false, reason: 'missing' }; }
  if (!isDir) return { home, ok: false, reason: 'not-a-folder' };
  try { accessSync(home, constants.R_OK | constants.W_OK); } catch { return { home, ok: false, reason: 'not-writable' }; }
  if (!existsSync(join(home, 'hive', 'registry.json'))) return { home, ok: false, reason: 'not-a-hive' };
  return { home, ok: true };
}
