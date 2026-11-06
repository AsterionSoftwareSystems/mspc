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

/**
 * t-2062 S9 — every ASTRAL store MSPC opens, in one place.
 *
 * `loadAstral` below is the ONLY place this process constructs an AstralBackend: `selectBackend`
 * and the quarantine dashboard both come through it. That makes it the honest home for the three
 * things S9 asks of MSPC for every store, rather than three lists of call sites to keep in step:
 * the PN-1 lock lease on Linux, the handle the shutdown needs to close, and the handle the idle
 * verify runs against.
 */
export interface AstralHandle {
  /** ASTRAL's own object — the adapter exposes it as `readonly astral`. Narrow on purpose: these
   *  are the only members MSPC calls on it, and each is optional so a build of astral-scm that
   *  predates one of them degrades instead of throwing. */
  astral?: {
    close?: () => void;
    verify?: () => Promise<unknown>;
    enableLockLease?: () => Promise<{ features: string[] }>;
    /** t-2062 S9 (god's D2): the downgrade hatch. STAGED on ASTRAL's side — it removes the newest
     *  feature present and says which — so MSPC only ever calls it where it armed the lease
     *  itself and can check the answer. See scm/astralLeaseRollback.ts. */
    rollbackMigration?: () => Promise<unknown>;
    /** t-2080 (Stanley, asked for by Jim): the TARGETED undo the hatch actually wants. Under the
     *  lock, from fresh FEATURES: removes `lockLease` if the store has it, returns
     *  `{removed:null}` if it does not, and never touches another feature. Optional like every
     *  other member here, because a vendored astral-scm that predates it must degrade rather
     *  than throw — and until it is there the hatch keeps using the staged call with guards. */
    rollbackLockLease?: () => Promise<{ removed: 'lockLease' | null }>;
    storeDir?: unknown;
  };
}

/** Opened in this process and not yet closed. A Set, so the same backend tracked twice closes
 *  once; cleared by `closeAstralBackends` so a second shutdown pass is a no-op. */
const openBackends = new Set<SourceControlBackend>();

/** PN-1 (t-2068) is OPT-IN: a store without the `lockLease` feature is unprotected against a
 *  binary from another pid namespace. The option below only arms a NEW store, so an existing one
 *  needs `enableLockLease()` — this is that call, best-effort.
 *
 *  Best-effort DELIBERATELY: `enableLockLease` throws on a system with no pid namespace, and can
 *  refuse while another process is using the store. Letting that turn into "astral unavailable"
 *  would trade a store that is merely unprotected for no source control at all, which is the worse
 *  failure — but it is a real downgrade, so it is logged rather than swallowed. */
/** t-2062 S9 (Jim's item 3): the LAST lease answer for a handle, so the caller that knows the
 *  store's FINAL state — after a migration has had its chance — can surface a real downgrade
 *  instead of the transient schema-1 refusal every 676 -> 677 upgrade produces at open. Keyed on
 *  the handle itself and weak, so a closed backend takes its entry with it. Absent means "not
 *  applicable here" (off Linux nothing is attempted and nothing is recorded). */
const leaseByBackend = new WeakMap<object, { ok: boolean; reason?: string }>();

export function leaseState(backend: object | null | undefined): { ok: boolean; reason?: string } | undefined {
  return backend ? leaseByBackend.get(backend) : undefined;
}

/**
 * t-2062 S9 — the lease answer for a STORE, not for one handle.
 *
 * Kelly's K2 made the rule explicit for the hatch: MSPC holds several handles on one store, the
 * lease is a property of the STORE, and any handle that armed it is evidence the store has it.
 * The same rule has to govern the downgrade CARD, or a store another handle armed perfectly well
 * gets reported as unprotected because the handle that happened to migrate it could not arm.
 *
 * A store nothing was attempted on is `undefined`, exactly like the per-handle answer: off Linux
 * there is no downgrade to report. Otherwise the best answer wins, and the reason carried is the
 * first real failure, so the card still names something a human can act on.
 */
export function storeLeaseState(storeDir: unknown): { ok: boolean; reason?: string } | undefined {
  if (typeof storeDir !== 'string' || !storeDir) return undefined;
  let worst: { ok: boolean; reason?: string } | undefined;
  for (const backend of openBackends) {
    const handle = backend as SourceControlBackend & AstralHandle;
    if (handle.astral?.storeDir !== storeDir) continue;
    const state = leaseByBackend.get(backend);
    if (!state) continue;
    if (state.ok) return { ok: true };
    worst ??= state;
  }
  return worst;
}

/**
 * t-2062 S9 (Jim's second-pass P1 and P2): stores this process has taken the lock lease OFF.
 *
 * Two bugs share one cause, and Jim proved both by running them rather than reading them.
 *
 * ASTRAL decides what `rollbackMigration()` undoes from the handle's IN-MEMORY feature list,
 * loaded when the handle opened and changed only by its own add/remove. So after the hatch
 * removes the lease on a handle, that handle believes the newest feature is now the JOURNAL — and
 * a second click returns `{from:3,to:2}`: schema 2, journal gone. My code reported that as a
 * failure, but only after the damage, under a dialog that had promised nothing else would be
 * rolled back.
 *
 * The other half is the mirror image: a NEW handle reads the features from disk, so the very next
 * spawn arms the lease again and silently undoes the hatch — and the human downgrades into a
 * store 0.4.676 still refuses.
 *
 * Per STORE, not per handle, and for the life of the process: the fact being remembered is about
 * the store on disk, and a restart is exactly when it stops being true (starting 0.4.677 again
 * arms every store it opens, which the hatch's dialog says out loud).
 */
const leaseRolledBack = new Set<string>();

export function noteLeaseRolledBack(storeDir: string): void {
  if (storeDir) leaseRolledBack.add(storeDir);
}

export function wasLeaseRolledBack(storeDir: unknown): boolean {
  return typeof storeDir === 'string' && leaseRolledBack.has(storeDir);
}

/** Test seam only: the set lives for the life of the process, which a test cannot restart. */
export function forgetLeaseRollbacks(): void {
  leaseRolledBack.clear();
}

export async function armLockLease(
  backend: Partial<AstralHandle>,
  log: (event: Record<string, unknown>) => void,
  when: 'open' | 'after-migration' = 'open'
): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  const astral = backend.astral;
  // Jim's P2: a NEW handle reads the features from disk, so without this the next spawn arms the
  // lease again and silently undoes the hatch the human just ran. Skipping is the whole point —
  // and it is recorded, because "we deliberately did not arm this" is not the same event as a
  // failed arm, and PN-1 really is off until 0.4.677 starts again.
  if (wasLeaseRolledBack(astral?.storeDir)) {
    log({ kind: 'scm', op: 'lock-lease', when, ok: false, skipped: true,
      reason: 'this run took the lock lease off this store for a downgrade; it is armed again on the next start' });
    return false;
  }
  if (typeof astral?.enableLockLease !== 'function') {
    const reason = 'this build of astral-scm has no enableLockLease()';
    leaseByBackend.set(backend, { ok: false, reason });
    log({ kind: 'scm', op: 'lock-lease', when, ok: false, reason });
    return false;
  }
  try {
    const { features } = await astral.enableLockLease();
    leaseByBackend.set(backend, { ok: true });
    log({ kind: 'scm', op: 'lock-lease', when, ok: true, features });
    return true;
  } catch (e) {
    // t-2062 S9, Jim's P2: the commonest reason this throws is a store still at schema 1 —
    // `enableLockLease` refuses below schema 2 — which is exactly the 676 -> 677 upgrade. It is
    // not a permanent failure, so the caller that MIGRATES the store arms it again afterwards
    // (`when: 'after-migration'`) instead of leaving PN-1 off until some later load.
    const reason = e instanceof Error ? e.message : String(e);
    leaseByBackend.set(backend, { ok: false, reason });
    log({ kind: 'scm', op: 'lock-lease', when, ok: false, reason });
    return false;
  }
}

/** t-2062 S9: `Astral.close()` on shutdown, for every store this process opened. Never throws —
 *  a shutdown that dies here would lose exactly what closing is for. Returns how many it closed. */
export function closeAstralBackends(log?: (event: Record<string, unknown>) => void): number {
  let closed = 0;
  for (const backend of openBackends) {
    const astral = (backend as SourceControlBackend & AstralHandle).astral;
    try {
      if (typeof astral?.close === 'function') { astral.close(); closed++; }
    } catch (e) {
      try { log?.({ kind: 'scm', op: 'close', ok: false, reason: e instanceof Error ? e.message : String(e) }); } catch { /* shutting down */ }
    }
  }
  openBackends.clear();
  try { log?.({ kind: 'scm', op: 'close', ok: true, closed }); } catch { /* shutting down */ }
  return closed;
}

/** Every handle open right now — a copy, never the live Set. The SHUTDOWN wants this one: each
 *  handle owns its own watchers and timers, so each has to be closed. */
export function openAstralBackends(): (SourceControlBackend & AstralHandle)[] {
  // t-2062 S9: typed as handles for the same reason openAstralStores is — every caller wants
  // `.astral`, and the shutdown is the only one that does not.
  return [...openBackends] as (SourceControlBackend & AstralHandle)[];
}

/**
 * One handle per distinct STORE, for work that is about the store rather than the handle.
 *
 * MSPC can hold several handles on the same store at once — the quarantine dashboard opens its
 * own (it is repo-agnostic by design), the startup preflight opens one, and each spawn's
 * `selectBackend` opens one. The idle full verify re-reads and re-hashes every object under the
 * store lock, so running it once per HANDLE would do the same expensive work two or three times
 * over for identical information, and each pass would queue behind the last.
 *
 * Keyed on `astral.storeDir`. A handle that cannot say where its store is counts as its own store
 * rather than being dropped: skipping it would mean never verifying it at all, and this function
 * exists to save duplicate work, not to decide what is worth verifying.
 */
/**
 * t-2062 S9 (Kelly's K1) — close every handle this process holds on ONE store.
 *
 * The hatch needs it. ASTRAL's `addFeature` writes the feature list from the HANDLE's cache, so
 * a second handle that still believes the lease is on writes it straight back on its next
 * mutation (a native workspace, the journal, tree2) — Kelly measured exactly that: the hatch
 * removes the lease through handle A, handle B adds `nativeWs`, and the file comes back as
 * `["journal","lockLease","nativeWs"]`. The human has been told "removed, quit now" and 0.4.676
 * still refuses the store.
 *
 * So after a successful rollback the OTHER handles on that store stop existing. Closing is the
 * only lever MSPC has: it cannot refresh another handle's cache, and it must not keep a handle
 * alive that can resurrect what the human just removed. A later `loadAstral` on the same store
 * re-opens with a fresh cache and does NOT re-arm, because `wasLeaseRolledBack` already stops it.
 */
export function closeAstralStoreHandles(
  storeDir: string,
  log?: (event: Record<string, unknown>) => void,
  /** Kelly's K3: the ASTRAL object to spare, NOT the backend that wraps it. It was typed `object`
   *  and compared against the backend, while every caller naturally has `backend.astral` in hand
   *  — so `backend === keep` was a backend against its own `.astral`, never equal, and the handle
   *  the hatch had just acted THROUGH was closed and untracked with the rest. Typed to the thing
   *  that is actually compared, so the mismatch cannot be written again. */
  keepAstral?: AstralHandle['astral']
): number {
  if (!storeDir) return 0;
  let closed = 0;
  for (const backend of [...openBackends]) {
    const astral = (backend as SourceControlBackend & AstralHandle).astral;
    if (keepAstral && astral === keepAstral) continue;
    if (astral?.storeDir !== storeDir) continue;
    try {
      if (typeof astral?.close === 'function') astral.close();
    } catch (e) {
      try { log?.({ kind: 'scm', op: 'close-store', ok: false, reason: e instanceof Error ? e.message : String(e) }); } catch { /* best-effort */ }
    }
    // Untracked whether or not close() threw: a handle we have abandoned must not be closed
    // again at shutdown, and must not be offered to the verify or to a later hatch run.
    openBackends.delete(backend);
    closed++;
  }
  try { log?.({ kind: 'scm', op: 'close-store', ok: true, closed }); } catch { /* best-effort */ }
  return closed;
}

export function openAstralStores(): (SourceControlBackend & AstralHandle)[] {
  // The whole reason this returns handles is so the caller can reach `.astral`, so it says so in
  // the type instead of making every caller re-assert it. t-2062 S9: that also keeps the caller
  // (`idleVerifyTick`) plain JS, which is what lets a test LIFT and RUN it rather than regex it.
  const byStore = new Map<string, SourceControlBackend & AstralHandle>();
  const unknown: (SourceControlBackend & AstralHandle)[] = [];
  for (const backend of openBackends) {
    const handle = backend as SourceControlBackend & AstralHandle & { astral?: { storeDir?: unknown } };
    const dir = handle.astral?.storeDir;
    if (typeof dir === 'string' && dir) {
      if (!byStore.has(dir)) byStore.set(dir, handle);
    } else {
      unknown.push(handle);
    }
  }
  return [...byStore.values(), ...unknown];
}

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
  // LANDING-REBASE MERGE (Oscar, 2026-11-03): main added `coreBinaryDir` (t-2096, the native core
  // prebuilds) and S9 added `log` to this same signature; both are kept, and the ORDER is the whole
  // lesson. My first resolution put `coreBinaryDir` 4th "exactly as main has it", which silently
  // repositioned `log` for every caller that already passed it: index.ts's preflight (TS2345, found
  // by typecheck and by Jim independently) AND TEN call sites in S9's own test file, which then got
  // the no-op logger and asserted on events nobody emitted — six red tests whose message was about
  // lock leases and whose cause was a comma.
  // `log` stays 4th, where S9 and its tests already pass it, and `coreBinaryDir` goes 5th. Only ONE
  // call site in the whole tree then changes (the one below, in this file), instead of eleven in
  // reviewed code. Choose the parameter order that keeps the most reviewed call sites correct.
  log: (event: Record<string, unknown>) => void = () => { /* no-op */ },
  coreBinaryDir?: string
): Promise<SourceControlBackend | null> {
  // t-2131: which ASTRAL, which native dirs and switches, on every load (the 678 Windows crash needed this to be read).
  const loadInfo = { module: modulePath, watchDir: watchBinaryDir ?? null, coreDir: coreBinaryDir ?? null, ASTRAL_NATIVE: process.env.ASTRAL_NATIVE ?? null, ASTRAL_WATCH: process.env.ASTRAL_WATCH ?? null };
  console.log(`[scm] astral module=${modulePath} watchDir=${watchBinaryDir ?? '-'} coreDir=${coreBinaryDir ?? '-'} ASTRAL_NATIVE=${process.env.ASTRAL_NATIVE ?? '-'} ASTRAL_WATCH=${process.env.ASTRAL_WATCH ?? '-'}`);
  try { log({ event: 'astral-load', ...loadInfo }); } catch { /* best-effort */ }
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
    // t-2062 S9: `lockLease` arms PN-1 on a NEW store on Linux; an EXISTING one is armed by
    // `armLockLease` below, because the option only applies at creation.
    // LANDING-REBASE MERGE: main's `coreBinaryDir` is forwarded here too (t-2096 ships the native
    // core prebuilds, and a vendored copy that cannot find them loses the core silently). Same
    // literal-object rule as before — never a spread of caller input.
    const openOpts: { watchBinaryDir?: string; coreBinaryDir?: string; lockLease?: boolean } = {};
    if (watchBinaryDir) openOpts.watchBinaryDir = watchBinaryDir;
    if (coreBinaryDir) openOpts.coreBinaryDir = coreBinaryDir;
    if (process.platform === 'linux') openOpts.lockLease = true;
    const backend = new (Ctor as new (storeDir?: string, opts?: { watchBinaryDir?: string; coreBinaryDir?: string; lockLease?: boolean }) => SourceControlBackend)(storeDir, openOpts);
    if (!backend || typeof backend.health !== 'function') return null;
    // Tracked BEFORE the lease call: if arming throws its way out of every guard, the store is
    // still open and the shutdown still has to close it.
    openBackends.add(backend);
    await armLockLease(backend as SourceControlBackend & AstralHandle, log);
    return backend;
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

/** Why `loadAstral` returned null, in the words the operator needs — ONE definition, because
 *  t-2062 S9 added a second reader: the startup banner for a build that cannot run the DEFAULT
 *  backend says the same thing `select` would have said per spawn. */
export async function astralUnavailableReason(astralModule: string): Promise<string> {
  return await astralModuleLoadedButEmpty(astralModule)
    ? `astral unavailable: "${astralModule}" loaded but exports no AstralBackend — likely the vendor stub (did a plain "npm install"/"npm ci" revert "npm run vendor:astral"? re-run it)`
    : `astral unavailable: package not found ("${astralModule}")`;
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
  const astral = await loadAstral(astralModule, opts.astralStoreDir, opts.watchBinaryDir, log, opts.coreBinaryDir);
  if (!astral) {
    const reason = await astralUnavailableReason(astralModule);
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
