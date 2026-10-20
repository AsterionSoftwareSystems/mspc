/**
 * t-2045 (angela's K2 follow-up to t-2041): surfacing ASTRAL's workspace quarantine
 * in MSPC — showing what is piling up, and letting a human confirm a one-off delete,
 * so nothing silently accumulates forever (t-2041's own GC only frees what it can
 * PROVE is safe; anything borderline just sits in quarantine/preserved otherwise).
 *
 * Agreed with Stanley (ASTRAL, 2026-10-19) as astral-specific: these two methods
 * live on `AstralBackend`, NOT on the shared `SourceControlBackend` v1 contract —
 * `git` has no quarantine concept, so this never touches select()'s default or the
 * v1 contract (that's S9's job). Reached by duck-typing the loaded backend object
 * rather than a static import, because the installed `astral-scm` build may not
 * carry these methods yet (Stanley is adding them; landing is a separate, still-
 * open timing question with god). Until it does, every call here resolves exactly
 * like a repo with nothing in quarantine — no error, no crash, nothing to show.
 */
import type { OpContext, SourceControlBackend } from './types';
import { loadAstral, DEFAULT_ASTRAL_MODULE } from './select';

export interface QuarantineEntry {
  id: string;
  workspaceId: string;
  repoPath: string;
  originalPath: string;
  path: string;
  state: 'moving' | 'quarantined' | 'preserved' | 'deleted' | 'aborted';
  note?: string;
  createdAt: string;
  checkedAt?: string;
  /** Uncaptured files (ignored, or excluded secrets) that went with the directory —
   *  named so no discard is silent. */
  uncaptured?: string[];
  /** The same check ASTRAL's own GC sweep would make, as a dry run: lets the UI show
   *  what a confirm would actually do BEFORE the human clicks it. */
  deletable: 'safe' | 'needs-capture' | 'no';
  why?: string;
}

export interface ConfirmDeleteResult {
  deleted: boolean;
  reason?: string;
  /** Set when ASTRAL captured a 'preserved' entry's changes as a checkpoint before
   *  deleting it — so a human 'yes' never loses work, only the leftover directory. */
  capturedAs?: string;
}

interface AstralHandle {
  /** Global, repo-agnostic — every entry in the whole store, newest first. Each
   *  entry already carries its own `repoPath`.
   *
   *  Jim's F2 (t-2045 re-pass): Stanley's first signature message described this
   *  as synchronous ("no lock") — his own mistake, corrected once committed: it is
   *  ALWAYS async (the dry run scans directories on disk), confirmed final at
   *  ASTRAL d829b23. `.find()` on the raw, un-awaited return value used to throw,
   *  so the real delete path never actually ran against the real build
   *  (fail-closed, no data lost, but silently dead). */
  listQuarantine(): Promise<QuarantineEntry[]>;
}

interface AstralBackendWithQuarantine extends SourceControlBackend {
  astral?: AstralHandle;
  confirmDeleteQuarantine?(repoPath: string, id: string, ctx: OpContext): Promise<ConfirmDeleteResult>;
}

export interface QuarantineLoadOptions {
  /** Same meaning as `SelectOptions.astralModule` — defaults to the real package. */
  astralModule?: string;
  /** Same meaning as `SelectOptions.astralStoreDir`. */
  astralStoreDir?: string;
}

/** A repo-agnostic astral backend handle for the dashboard, or `null` when ASTRAL
 *  isn't installed/loadable — never throws. Deliberately bypasses `selectBackend`'s
 *  per-repo health gate (see `loadAstral`'s own doc): quarantine can span several
 *  repos, and there may be no single one to health-check against (e.g. nothing is
 *  currently spawned in astral mode at all, yet an older session's entries remain
 *  in the store). */
export async function loadQuarantineHandle(opts: QuarantineLoadOptions = {}): Promise<SourceControlBackend | null> {
  return loadAstral(opts.astralModule ?? DEFAULT_ASTRAL_MODULE, opts.astralStoreDir);
}

/** Never throws: a non-astral backend, a `null` handle (ASTRAL not loadable), or
 *  an astral build that doesn't carry this method yet, all answer with an empty
 *  list — indistinguishable from "nothing in quarantine anywhere", which is also
 *  true today either way. Always `async` (Jim's F2): the real ASTRAL build
 *  returns a Promise here, not a plain array — awaiting is required, not optional. */
export async function listQuarantine(backend: SourceControlBackend | null): Promise<QuarantineEntry[]> {
  if (!backend || backend.id !== 'astral') return [];
  const astral = (backend as AstralBackendWithQuarantine).astral;
  if (!astral || typeof astral.listQuarantine !== 'function') return [];
  return await astral.listQuarantine();
}

/** `ctx.actor` MUST be `'human'` — this is a one-off, explicitly confirmed deletion,
 *  never something an agent or MSPC's own automation triggers on its own. Enforced
 *  HERE, at the MSPC boundary, in addition to whatever ASTRAL itself checks: a
 *  future caller wiring this into an automatic path by mistake fails loud, not
 *  quiet. "Not supported yet" is reported the same way a real refusal is —
 *  `deleted:false` with a reason — never thrown, so the UI can always just show it. */
export async function confirmDeleteQuarantine(
  backend: SourceControlBackend | null,
  repoPath: string,
  id: string,
  ctx: OpContext
): Promise<ConfirmDeleteResult> {
  if (ctx.actor !== 'human') {
    throw new Error('confirmDeleteQuarantine requires a human-confirmed OpContext (ctx.actor must be "human")');
  }
  // Jim's F2 (caught by the real end-to-end test, not a mock): the real
  // AstralBackend method relies on its own `this` internally (idempotency
  // bookkeeping via `this.once(...)`). Extracting the method into a bare
  // reference and calling THAT loses the binding (`this` becomes `undefined`
  // inside it) — it has to be called AS a method on `b`, never de-referenced
  // first, however harmless that looked against every mocked test double here.
  const b = backend && backend.id === 'astral' ? (backend as AstralBackendWithQuarantine) : undefined;
  if (!b || typeof b.confirmDeleteQuarantine !== 'function') {
    return { deleted: false, reason: 'this ASTRAL build does not support quarantine management yet' };
  }
  return b.confirmDeleteQuarantine(repoPath, id, ctx);
}
