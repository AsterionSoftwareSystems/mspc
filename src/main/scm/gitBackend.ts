/**
 * t-2033 — the `git` SourceControlBackend: wraps git.ts's EXISTING functions with
 * ZERO behaviour change. This is the backend `select()` returns by default and the
 * one `auto` falls back to; `astral` is a separate, optional module (select.ts).
 *
 * Electron-free, deps injected (the winPath.ts/enginePreflight.ts idiom Jim's audit
 * calls out): `log` defaults to a no-op so this module is trivially testable without
 * a real hive singleton, and `worktreesRoot` is supplied by the caller rather than
 * read from app config here.
 */

import { safeJoin } from '../fs';
import {
  addWorktree, agentBranchFor, getBranch, isRepo, removeWorktree, resolveRev, worktreeHasUnintegratedWork
} from '../git';
import {
  ScmError,
  SCM_CONTRACT_VERSION,
  type BackendId,
  type HealthReport,
  type OpContext,
  type ReleaseResult,
  type SourceControlBackend,
  type Workspace,
  type WorkspaceRequest,
  type WorkspaceStatus
} from './types';

export interface GitBackendOptions {
  /** Root directory new agent worktrees are created under (e.g. `<harnessHome>/worktrees`).
   *  Required only when `allocateWorkspace` is called with `isolate: true`. */
  worktreesRoot?: string;
  /** One `kind: 'scm'` event per operation (§4.3). Defaults to a no-op. Production
   *  wiring (a later card) would pass `hive.appendLog.bind(hive)`. */
  log?: (event: Record<string, unknown>) => void;
}

const ID: BackendId = 'git';

export function createGitBackend(opts: GitBackendOptions = {}): SourceControlBackend {
  const log = opts.log ?? (() => { /* no-op by default */ });

  async function health(repoPath: string): Promise<HealthReport> {
    const repo = await isRepo(repoPath);
    return {
      backend: ID,
      ok: true, // the git backend itself is always "ok" — only the TARGET repo can be incompatible
      contractVersion: SCM_CONTRACT_VERSION,
      repo: { path: repoPath, isRepo: repo, compatible: repo, reasons: repo ? [] : ['not a git repository'] },
      // git has none of ASTRAL's capabilities — not even publish, while MSPC does not publish itself.
      capabilities: { checkpoints: false, cuts: false, provenance: false, publish: false }
    };
  }

  async function allocateWorkspace(req: WorkspaceRequest, ctx: OpContext): Promise<Workspace> {
    const startedAt = Date.now();
    const logResult = (ws: Workspace | null, error?: ScmError): void => {
      log({
        kind: 'scm', op: 'allocate', opId: ctx.opId, backend: ID, taskId: ctx.taskId, agentId: ctx.agentId,
        workspaceId: ws?.workspaceId, baseCommit: ws?.baseCommit, ok: !error,
        ...(error ? { code: error.code } : {}), ms: Date.now() - startedAt
      });
    };
    try {
      // N2 (angela's t-2033 review, closed here): respect OpContext.signal the same
      // way ASTRAL's own adapter does — cancel BEFORE any mutation, never halfway.
      if (ctx.signal?.aborted) {
        throw new ScmError('interrupted', 'aborted before any mutation', ctx.opId);
      }
      if (!(await isRepo(req.repoPath))) {
        throw new ScmError('not-a-repo', `${req.repoPath} is not a git repository`, ctx.opId, false);
      }
      const br = await getBranch(req.repoPath);
      const baseBranch = req.baseRef ?? ('current' in br && br.current ? br.current : 'main');
      const baseCommit = await resolveRev(req.repoPath, baseBranch);
      if (!baseCommit) {
        throw new ScmError('base-unresolved', `could not resolve base ref "${baseBranch}" in ${req.repoPath}`, ctx.opId, false);
      }

      if (!req.isolate) {
        const ws: Workspace = {
          workspaceId: req.repoPath, backend: ID, path: req.repoPath, repoPath: req.repoPath,
          baseCommit, baseRef: baseBranch, isolated: false
        };
        logResult(ws);
        return ws;
      }

      if (!opts.worktreesRoot) {
        throw new ScmError('internal', 'git backend: isolate requested but no worktreesRoot was configured', ctx.opId, false);
      }
      const wtPath = safeJoin(opts.worktreesRoot, req.slug);
      if (!wtPath) {
        throw new ScmError('path-unsafe', `slug "${req.slug}" would escape worktreesRoot`, ctx.opId, false);
      }
      const added = await addWorktree(req.repoPath, wtPath, baseBranch);
      if (!added.ok) {
        throw new ScmError('internal', added.error ?? 'git worktree add failed', ctx.opId);
      }
      // Kelly's N4: addWorktree's OWN fallback (the intended agent/<slug> branch
      // already exists) checks out baseBranch directly instead — reporting
      // agentBranchFor(wtPath) here regardless would claim a branch the worktree
      // was never actually put on. Ask git what it REALLY checked out; the
      // intended name is only a fallback for the (should-never-happen) case where
      // that query itself fails.
      const realBranch = await getBranch(wtPath);
      const branch = 'current' in realBranch && realBranch.current ? realBranch.current : agentBranchFor(wtPath);
      const ws: Workspace = {
        workspaceId: wtPath, backend: ID, path: wtPath, repoPath: req.repoPath,
        baseCommit, baseRef: baseBranch, branch, isolated: true
      };
      logResult(ws);
      return ws;
    } catch (e) {
      const err = e instanceof ScmError ? e : new ScmError('internal', e instanceof Error ? e.message : String(e), ctx.opId);
      logResult(null, err);
      throw err;
    }
  }

  async function releaseWorkspace(ws: Workspace, ctx: OpContext): Promise<ReleaseResult> {
    const startedAt = Date.now();
    const logResult = (r: ReleaseResult): void => {
      log({
        kind: 'scm', op: 'release', opId: ctx.opId, backend: ID, taskId: ctx.taskId, agentId: ctx.agentId,
        workspaceId: ws.workspaceId, ok: true, removed: r.removed, preserved: r.preserved, ms: Date.now() - startedAt
      });
    };
    if (!ws.isolated) {
      // A shared cwd is never "released" — there is nothing to remove, and removing
      // the user's own working tree would be the one thing this adapter must never do.
      const r: ReleaseResult = { removed: false, preserved: false, detail: 'not isolated; nothing to release' };
      logResult(r);
      return r;
    }
    // Kelly's F1 (t-2036 gate): gate against the LIVE base branch, not the frozen
    // OID — a workspace whose commits already landed in base (e.g. a fast-forward
    // merge while the agent was still running) must read as integrated, which only
    // the branch's CURRENT tip can answer. ws.baseCommit alone would call that
    // commit "still ahead" forever, since the OID itself never moves.
    const work = await worktreeHasUnintegratedWork(ws.path, ws.baseRef ?? ws.baseCommit);
    if (work.keep) {
      const r: ReleaseResult = { removed: false, preserved: true, detail: work.detail };
      logResult(r);
      return r;
    }
    const removed = await removeWorktree(ws.repoPath, ws.path);
    // t-2034 F1 (Jim): removeWorktree (no --force) re-verifies atomically at
    // remove time. A refusal here, even though the gate above just said "clean",
    // means something wrote into the worktree in the race window between the two —
    // the SAME "unintegrated work" case as `work.keep`, not a different failure
    // mode. Treat it as preserved, never as a silent no-op.
    const r: ReleaseResult = removed.ok
      ? { removed: true, preserved: false, detail: work.detail }
      : { removed: false, preserved: true, detail: removed.error ?? 'removeWorktree failed' };
    logResult(r);
    return r;
  }

  async function status(ws: Workspace): Promise<WorkspaceStatus> {
    // Same reasoning as releaseWorkspace's F1 fix: the live branch answers
    // "integrated yet", not the frozen OID.
    const work = await worktreeHasUnintegratedWork(ws.path, ws.baseRef ?? ws.baseCommit);
    return {
      workspaceId: ws.workspaceId,
      backend: ID,
      dirty: work.dirty,
      // null = unknown (the rev-list query itself failed) — reported honestly rather
      // than as a bare 0, which `work.ahead` falls back to internally and would
      // otherwise read as "definitely not ahead" when the truth is "we don't know".
      aheadOfBase: work.aheadKnown ? work.ahead : null,
      // A shared (non-isolated) cwd has no worktree of its own to preserve.
      preserved: ws.isolated ? work.keep : false,
      pending: []
    };
  }

  return { id: ID, health, allocateWorkspace, releaseWorkspace, status };
}
