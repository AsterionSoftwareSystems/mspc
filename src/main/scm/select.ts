/**
 * t-2033 — picks the SourceControlBackend for a given mode, ONCE, before anything
 * starts (§4.2). `git` always resolves. `auto` falls back to git and logs why,
 * never throwing. `astral` either resolves to a real, healthy backend or throws an
 * actionable ScmError — it never silently becomes git.
 *
 * ASTRAL is loaded only through a dynamic import of a configured module path, never
 * a hard dependency — this module (and MSPC's package.json) has no reference to it
 * at all. Today, with no `@astral/core` package installed anywhere, `astral`/`auto`
 * always resolve through the "unavailable" branch below; that is the correct,
 * measured behaviour for this stage (Jim's t-2031 audit, §6: ASTRAL's own core is a
 * separate card, t-2032).
 */

import {
  ScmError,
  SCM_CONTRACT_VERSION,
  type BackendMode,
  type SourceControlBackend
} from './types';
import { createGitBackend, type GitBackendOptions } from './gitBackend';

export interface SelectOptions {
  /** Forwarded to the git backend. */
  git?: GitBackendOptions;
  /** What `astral` mode dynamically imports. Defaults to the real package name;
   *  overridable so a test (or a future local dev setup pointing at Stanley's
   *  ~/Escritorio/ASTRAL build) can exercise this without publishing anything. */
  astralModule?: string;
  /** One `kind: 'scm', op: 'select'` event per call (§4.3). Defaults to a no-op. */
  log?: (event: Record<string, unknown>) => void;
}

export interface SelectResult {
  backend: SourceControlBackend;
  mode: BackendMode;
  /** Only set when `mode: 'auto'` fell back to git. */
  fallback?: string;
}

const DEFAULT_ASTRAL_MODULE = '@astral/core';

/** The shape an ASTRAL package is expected to export: a factory, sync or async,
 *  producing one `SourceControlBackend`. Returns null on anything that doesn't
 *  look like that — a missing/incompatible package is "unavailable", not a crash. */
async function loadAstral(modulePath: string): Promise<SourceControlBackend | null> {
  let mod: unknown;
  try {
    mod = await import(modulePath);
  } catch {
    return null;
  }
  const exported = mod as { createAstralBackend?: unknown; default?: unknown };
  const factory = typeof exported.createAstralBackend === 'function'
    ? exported.createAstralBackend
    : typeof exported.default === 'function' ? exported.default : null;
  if (!factory) return null;
  try {
    const backend = await (factory as () => SourceControlBackend | Promise<SourceControlBackend>)();
    return backend && typeof (backend as SourceControlBackend).health === 'function' ? backend as SourceControlBackend : null;
  } catch {
    return null;
  }
}

export async function selectBackend(
  mode: BackendMode,
  repoPath: string,
  opts: SelectOptions = {}
): Promise<SelectResult> {
  const log = opts.log ?? (() => { /* no-op by default */ });
  const git = createGitBackend(opts.git);
  const astralModule = opts.astralModule ?? DEFAULT_ASTRAL_MODULE;

  if (mode === 'git') {
    log({ kind: 'scm', op: 'select', backend: 'git', mode, fallback: false, ok: true });
    return { backend: git, mode };
  }

  // 'astral' or 'auto': resolve + health-check astral exactly once, before the
  // caller does anything with the result — the backend is then fixed for the
  // whole workspace (§4.2: "never changes mid-flight").
  const astral = await loadAstral(astralModule);
  if (!astral) {
    const reason = `astral unavailable: package not found ("${astralModule}")`;
    if (mode === 'astral') {
      const err = new ScmError('unavailable', reason, undefined, false);
      log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: false, code: err.code });
      throw err;
    }
    log({ kind: 'scm', op: 'select', backend: 'git', mode, fallback: true, fallbackReason: reason, ok: true });
    return { backend: git, mode, fallback: reason };
  }

  const h = await astral.health(repoPath);
  const reason = !h.ok
    ? 'astral reported not ok'
    : h.contractVersion !== SCM_CONTRACT_VERSION
      ? `contract version mismatch (astral=${h.contractVersion}, mspc=${SCM_CONTRACT_VERSION})`
      : !h.repo.compatible
        ? `repo incompatible: ${h.repo.reasons.join('; ') || 'unspecified'}`
        : null;
  if (reason) {
    if (mode === 'astral') {
      const code = h.contractVersion !== SCM_CONTRACT_VERSION ? 'contract-mismatch' : 'incompatible';
      const err = new ScmError(code, reason, undefined, false);
      log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: false, code: err.code });
      throw err;
    }
    log({ kind: 'scm', op: 'select', backend: 'git', mode, fallback: true, fallbackReason: reason, ok: true });
    return { backend: git, mode, fallback: reason };
  }

  log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: true });
  return { backend: astral, mode };
}
