/**
 * t-525 (Jim's t-522 audit, F2 + F5): WHICH roots the renderer may name.
 *
 * fs:listDir/readFile/readBinary/writeFile take a `root` from the renderer, and
 * safeJoin only confines `rel` INSIDE that root — so a compromised renderer that
 * passes '/' (or any folder) could read or write any file the user can. The roots
 * are therefore decided HERE, in main, from what main already knows: the cwd of
 * every agent (the hive registry, the live pty sessions, the saved roster —
 * active, restorable and archived) plus the hive root, which is the god's own cwd.
 * Every legitimate caller in the renderer passes exactly one of those cwds
 * (FileTree, CodeEditor, IdePanel, useWorkspaceImage — see the t-525 test).
 *
 * harnessHome as a WHOLE is deliberately NOT a root: it also holds `.claude/`
 * and the provider configs, i.e. credentials, and no caller ever needs it.
 * A root counts when, after `~` expansion and realpath, it is one of these or
 * lies inside one. Anything else is refused by the caller, who logs it. Inside any
 * root, credential locations stay refused too (fs.ts credentialSegment).
 */
import { isAbsolute, resolve } from 'node:path';
import { credentialSegment, expandTilde, isInside, realpathLoose } from './fs';

export interface RootSources {
  hiveRoot: () => string | null;
  registryCwds: () => unknown[];
  ptyCwds: () => unknown[];
  rosterCwds: () => unknown[];
}

/** An absolute, symlink-resolved form of `p`, or null when `p` is not a usable absolute path. */
function canonical(p: unknown): string | null {
  if (typeof p !== 'string' || !p.trim() || p.includes('\0')) return null;
  const e = expandTilde(p);
  if (!isAbsolute(e)) return null;
  return realpathLoose(resolve(e));
}

/** Every root the renderer may name right now. Read live on each call: the roster changes. */
export function allowedRoots(src: RootSources): string[] {
  const out = new Set<string>();
  const add = (p: unknown) => { const c = canonical(p); if (c) out.add(c); };
  try { add(src.hiveRoot()); } catch { /* hive off */ }
  for (const list of [src.registryCwds, src.ptyCwds, src.rosterCwds]) {
    try { for (const c of list()) add(c); } catch { /* one source down never opens another */ }
  }
  return [...out];
}

/** True when `root` (as the renderer sent it) resolves to an allowed root or inside one. */
export function rootAllowed(root: unknown, roots: string[]): boolean {
  const c = canonical(root);
  return !!c && roots.some((a) => isInside(a, c));
}

/** The cwd strings in the renderer's roster snapshot. Its agent shape is opaque to main
 *  (roster.ts), so this only takes a string `cwd` from each entry of the three lists. */
export function cwdsFromRoster(snap: unknown): string[] {
  if (!snap || typeof snap !== 'object') return [];
  const s = snap as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ['agents', 'restorable', 'archived']) {
    const list = s[key];
    if (!Array.isArray(list)) continue;
    for (const a of list) {
      const cwd = a && typeof a === 'object' ? (a as { cwd?: unknown }).cwd : undefined;
      if (typeof cwd === 'string') out.push(cwd);
    }
  }
  return out;
}

/** A single FILE path the renderer names (kg:ingestFiles): under an allowed root AND
 *  not a credential location, both judged on the resolved path. */
export function pathAllowed(p: unknown, roots: string[]): boolean {
  const c = canonical(p);
  return !!c && roots.some((a) => isInside(a, c)) && !credentialSegment(c);
}
