import { existsSync, lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Runtime state that must stay on disk but must never be copied into every hive
 * history commit. `tasks.json` and `usage.json` are deliberately absent: they
 * are durable ledgers and continue to be versioned, just less frequently.
 */
export const HIVE_TRANSIENT_GIT_PATHS = [
  'cost-ledger.jsonl',
  'log.jsonl',
  'owner.lock',
  ':(glob)agents/*/.codex/**',
  ':(glob)agents/*/.kimi-code/**'
] as const;

/** Git's documented default; pin it locally so a global `gc.auto=0` cannot disable maintenance. */
export const HIVE_GC_AUTO = '6700';

/**
 * A live `git add` writes `objects/xx/tmp_obj_*` before atomically renaming it
 * to its object id. Only abandoned files older than this are cleanup targets.
 */
export const GIT_TEMP_OBJECT_MIN_AGE_MS = 60 * 60_000;

export interface GitTempCleanup {
  inspected: number;
  removed: number;
  bytes: number;
  failed: number;
}

const FANOUT = /^[0-9a-f]{2}$/;
const TEMP_OBJECT = /^tmp_obj_[A-Za-z0-9]+$/;

/**
 * Remove stale, abandoned loose-object temp files without walking packs or
 * touching any valid object. The narrow two-level grammar is intentional:
 * `.git/objects/<hex>/<tmp_obj_name>` is the only accepted target shape.
 */
export function cleanupStaleGitTempObjects(
  root: string,
  now = Date.now(),
  minAgeMs = GIT_TEMP_OBJECT_MIN_AGE_MS
): GitTempCleanup {
  const result: GitTempCleanup = { inspected: 0, removed: 0, bytes: 0, failed: 0 };
  const objects = join(root, '.git', 'objects');
  if (!existsSync(objects)) return result;

  let fanouts: string[];
  try { fanouts = readdirSync(objects); } catch { return result; }
  for (const fanout of fanouts) {
    if (!FANOUT.test(fanout)) continue;
    const dir = join(objects, fanout);
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!TEMP_OBJECT.test(name)) continue;
      result.inspected++;
      const candidate = join(dir, name);
      try {
        const st = lstatSync(candidate);
        if (!st.isFile() || st.isSymbolicLink() || now - st.mtimeMs < minAgeMs) continue;
        unlinkSync(candidate);
        result.removed++;
        result.bytes += st.size;
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}
