/**
 * t-2033/t-2036 — picks the SourceControlBackend for a given mode, ONCE, before
 * anything starts (§4.2). `git` always resolves. `auto` falls back to git and logs
 * why, never throwing. `astral` either resolves to a real, healthy backend or
 * throws an actionable ScmError — it never silently becomes git.
 *
 * ASTRAL is loaded only through a dynamic import of a configured module path, never
 * a hard dependency — this module (and MSPC's package.json) has no reference to it
 * at all. The real package is `astral-scm` (Stanley's t-2032, ~/Escritorio/ASTRAL),
 * pure ESM, exporting a class `AstralBackend` constructed `new AstralBackend(storeDir?)`.
 * It is not npm-published or linked into MSPC's node_modules, so the bare specifier
 * below resolves today only if an operator installs or links it; `astralModule` lets
 * a deployment point at it directly (e.g. an absolute path to its `dist/index.js`).
 */

import {
  ScmError,
  SCM_CONTRACT_VERSION,
  type BackendMode,
  type HealthReport,
  type SourceControlBackend
} from './types';
import { createGitBackend, type GitBackendOptions } from './gitBackend';

export interface SelectOptions {
  /** Forwarded to the git backend. */
  git?: GitBackendOptions;
  /** What `astral` mode dynamically imports. Defaults to the real package name
   *  (`astral-scm`); overridable to an absolute path (e.g.
   *  `~/Escritorio/ASTRAL/dist/index.js`, expanded by the caller) for a local dev
   *  setup or a test, since the package is not npm-published. */
  astralModule?: string;
  /** Forwarded to `new AstralBackend(storeDir)` — where ASTRAL keeps its own
   *  checkpoint/changeset store. Unset = ASTRAL's own default (its ASTRAL_HOME /
   *  XDG convention), which MSPC should not rely on; callers normally pass
   *  `<userData>/astral` (Jim's t-2031 audit §5). */
  astralStoreDir?: string;
  /** t-2056 (MSPC packaging, Kevin): forwarded verbatim as `OpenOptions.watchBinaryDir`
   *  to `new AstralBackend(storeDir, opts)` — the directory of astral-watch's
   *  prebuilt `.node` binaries (pure data; may live in `app.asar.unpacked`). Unset
   *  (the default — no build was vendored, or the operator disabled it): ASTRAL
   *  runs with no watcher, every `changes()` scans, exactly as before this card.
   *  NEVER forward a caller/renderer-supplied value here — this is the ONE field
   *  of `OpenOptions` MSPC sets; the test-only hooks (`testFsType` etc.) are not
   *  part of this type and cannot reach astral-scm through it (Kelly's gate
   *  condition #2: "production never passes test options"). */
  watchBinaryDir?: string;
  /** t-2096: forwarded verbatim as `OpenOptions.coreBinaryDir` — the directory of
   *  astral-core's prebuilt `.node` binaries, the same rules as `watchBinaryDir`
   *  (pure data from a fixed location, never a caller/renderer value). Unset:
   *  ASTRAL looks in its own packaged prebuilds, and runs its JS core (logged in
   *  the select event's `core`) wherever no verified build loads. */
  coreBinaryDir?: string;
  /** One `kind: 'scm', op: 'select'` event per call (§4.3). Defaults to a no-op. */
  log?: (event: Record<string, unknown>) => void;
}

export interface SelectResult {
  backend: SourceControlBackend;
  mode: BackendMode;
  /** Only set when `mode: 'auto'` fell back to git. */
  fallback?: string;
}

export const DEFAULT_ASTRAL_MODULE = 'astral-scm';

/** The shape the real `astral-scm` package exports: a class `AstralBackend`,
 *  constructed `new AstralBackend(storeDir?)`. Returns null on anything that
 *  doesn't look like that — a missing/incompatible package is "unavailable", not
 *  a crash, and a constructor that throws (e.g. a locked/corrupt store) is the
 *  same "unavailable", never a fatal error for `auto`.
 *
 *  Exported (t-2045): the quarantine dashboard needs a repo-AGNOSTIC backend
 *  handle (ASTRAL's own store is shared across repos) to call its global
 *  listQuarantine(), and `selectBackend` below is deliberately PER-REPO — it
 *  health-checks against one specific `repoPath` before returning, which a
 *  cross-repo "what's piling up, anywhere" view has no one repo to anchor on.
 *  This loader skips that repo-compatibility gate entirely; it only needs the
 *  package to load and the store to open. */
export async function loadAstral(
  modulePath: string,
  storeDir: string | undefined,
  watchBinaryDir?: string,
  coreBinaryDir?: string
): Promise<SourceControlBackend | null> {
  let mod: unknown;
  try {
    mod = await import(modulePath);
  } catch {
    return null;
  }
  const exported = mod as { AstralBackend?: unknown; default?: unknown };
  const Ctor = typeof exported.AstralBackend === 'function'
    ? exported.AstralBackend
    : typeof exported.default === 'function' ? exported.default : null;
  if (!Ctor) return null;
  try {
    // Literal object, never a spread of caller input — see SelectOptions.watchBinaryDir.
    const openOpts = { ...(watchBinaryDir ? { watchBinaryDir } : {}), ...(coreBinaryDir ? { coreBinaryDir } : {}) };
    const backend = new (Ctor as new (storeDir?: string, opts?: { watchBinaryDir?: string; coreBinaryDir?: string }) => SourceControlBackend)(storeDir, openOpts);
    return backend && typeof backend.health === 'function' ? backend : null;
  } catch {
    return null;
  }
}

/** Jim's first-pass suggestion on t-2056 (research/astral/review-t-2056-mspc-pkg-jim.md):
 *  a plain `npm install`/`npm ci` run AFTER `npm run vendor:astral` silently
 *  resolves astral-scm's `file:` dependency BACK to `vendor/astral-scm-stub/`
 *  — npm has no memory that a prior install was "the real one", it just
 *  re-resolves the declared dependency. `mode:'astral'` then silently reads
 *  as "package not found", indistinguishable from never having vendored
 *  anything at all — exactly the confusing case this refines the reason for.
 *  A second `import()` of the same resolved module is a cache hit (Node
 *  caches ES modules by resolved URL), so this costs nothing extra once
 *  `loadAstral` has already tried and failed the very same way. */
async function astralModuleLoadedButEmpty(modulePath: string): Promise<boolean> {
  let mod: unknown;
  try {
    mod = await import(modulePath);
  } catch {
    return false;
  }
  const exported = mod as { AstralBackend?: unknown; default?: unknown };
  return typeof exported.AstralBackend !== 'function' && typeof exported.default !== 'function';
}

/** N1 (angela's t-2033 review, closed here): `astral.health()` is third-party code
 *  that could throw instead of reporting `ok: false` (a contract violation this
 *  side must not trust). Never let that crash `select()` — treat a throw exactly
 *  like an unhealthy report. */
async function safeHealth(astral: SourceControlBackend, repoPath: string): Promise<HealthReport | null> {
  try {
    return await astral.health(repoPath);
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
  const astral = await loadAstral(astralModule, opts.astralStoreDir, opts.watchBinaryDir, opts.coreBinaryDir);
  if (!astral) {
    const reason = await astralModuleLoadedButEmpty(astralModule)
      ? `astral unavailable: "${astralModule}" loaded but exports no AstralBackend — likely the vendor stub (did a plain "npm install"/"npm ci" revert "npm run vendor:astral"? re-run it)`
      : `astral unavailable: package not found ("${astralModule}")`;
    if (mode === 'astral') {
      const err = new ScmError('unavailable', reason, undefined, false);
      log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: false, code: err.code });
      throw err;
    }
    log({ kind: 'scm', op: 'select', backend: 'git', mode, fallback: true, fallbackReason: reason, ok: true });
    return { backend: git, mode, fallback: reason };
  }

  const h = await safeHealth(astral, repoPath);
  const reason = !h
    ? 'astral health() threw instead of reporting — treated as unhealthy'
    : !h.ok
      ? 'astral reported not ok'
      : h.contractVersion !== SCM_CONTRACT_VERSION
        ? `contract version mismatch (astral=${h.contractVersion}, mspc=${SCM_CONTRACT_VERSION})`
        : !h.repo.compatible
          ? `repo incompatible: ${h.repo.reasons.join('; ') || 'unspecified'}`
          : null;
  if (reason) {
    if (mode === 'astral') {
      const code = h && h.contractVersion !== SCM_CONTRACT_VERSION ? 'contract-mismatch' : 'incompatible';
      const err = new ScmError(code, reason, undefined, false);
      log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: false, code: err.code });
      throw err;
    }
    log({ kind: 'scm', op: 'select', backend: 'git', mode, fallback: true, fallbackReason: reason, ok: true });
    return { backend: git, mode, fallback: reason };
  }

  // t-2096: name the core ASTRAL runs (native by default; js with its reason).
  log({ kind: 'scm', op: 'select', backend: 'astral', mode, fallback: false, ok: true, ...(h?.core ? { core: h.core.kind, ...(h.core.reason ? { coreReason: h.core.reason } : {}) } : {}) });
  return { backend: astral, mode };
}
