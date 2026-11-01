/**
 * t-2033 — the shared contract between MSPC and an optional ASTRAL backend (Jim's
 * t-2031 audit, §4.1/§4.2). This file has no logic: it is the shape both sides agree
 * on, so MSPC can load either backend behind one `SourceControlBackend` interface.
 *
 * `git` (gitBackend.ts) is the ONLY implementation that ships in MSPC itself — it
 * wraps git.ts's existing functions with ZERO behaviour change. `astral` is loaded
 * optionally (select.ts), never a hard dependency.
 */

export const SCM_CONTRACT_VERSION = 1;

export type BackendId = 'git' | 'astral';
export type BackendMode = 'git' | 'astral' | 'auto';

/** Every operation carries these, so logs and metadata can tie it to a task and
 *  agent, and a repeated opId is idempotent (the backend returns the already-
 *  registered result rather than redoing the op). */
export interface OpContext {
  opId: string;
  taskId?: string;
  agentId: string;
  actor: 'agent' | 'human' | 'system';
  signal?: AbortSignal;
}

export interface HealthReport {
  backend: BackendId;
  ok: boolean;
  version?: string;
  contractVersion: number;
  repo: {
    path: string;
    isRepo: boolean;
    compatible: boolean;
    /** Human-readable, why NOT compatible. Empty when compatible. */
    reasons: string[];
  };
  /** git never sets any of these true — it has none of ASTRAL's capabilities,
   *  including publish (MSPC does not publish itself today). */
  capabilities: { checkpoints: boolean; cuts: boolean; provenance: boolean; publish: boolean };
  /** t-2096 (ASTRAL): which core the backend runs — ASTRAL's native one by default,
   *  the JS one (with the reason) when its verified build does not load or
   *  ASTRAL_NATIVE=0. Optional: git and older astral-scm builds never set it. */
  core?: { kind: 'native' | 'js'; version?: string; reason?: string };
}

export interface WorkspaceRequest {
  /** The project the human (or spawn-request) chose. */
  repoPath: string;
  /** Default: the current branch of repoPath, else 'main' — today's rule. */
  baseRef?: string;
  /** false = share repoPath (today's default for normal agents). */
  isolate: boolean;
  /** Already slugified by the caller; the backend re-checks containment itself. */
  slug: string;
}

export interface Workspace {
  /** Stable id; for git this is the worktree path (or repoPath when not isolated). */
  workspaceId: string;
  backend: BackendId;
  /** The agent's cwd. */
  path: string;
  repoPath: string;
  /** The resolved OID, never the branch name — a branch can move; the commit a
   *  workspace was cut from can't. This is the PROVENANCE anchor: what the
   *  workspace was literally cut from, at allocation time, forever. */
  baseCommit: string;
  /** Kelly's F1 (t-2036 gate): the base branch's NAME, when the backend has one —
   *  additive and optional, so an implementation that doesn't track it (or
   *  ASTRAL, which may not need it) just omits it. Unlike `baseCommit`, this is
   *  meant to be RE-RESOLVED live: "has this workspace's work already landed in
   *  the base branch's CURRENT tip" is a different question from "what did it
   *  fork from", and answering it against the frozen OID instead would call an
   *  agent's own fast-forward-merged commit "still ahead" forever, because the
   *  OID never moves even after the branch absorbs exactly that commit. Callers
   *  doing an "is this integrated yet" check should prefer `baseRef ?? baseCommit`. */
  baseRef?: string;
  branch?: string;
  isolated: boolean;
}

export interface CheckpointResult { checkpointId: string; state: 'complete' | 'incomplete'; paths: number }
export interface CutRequest { workspaceId: string; summary: string; paths?: string[] }
export interface Cut { cutId: string; manifestDigest: string; baseCommit: string; paths: string[]; state: 'draft' }
export interface PublishRequest { cutIds: string[]; targetRef: string; push: false | { remote: string } }
export interface PublishResult {
  publicationId: string;
  state: 'commits_created' | 'published' | 'interrupted' | 'conflict' | 'rejected_remote';
  commits: Array<{ cutId: string; oid: string }>;
}

export interface WorkspaceStatus {
  workspaceId: string;
  backend: BackendId;
  dirty: boolean;
  /** null = unknown. Fail-safe: an unknown answer is treated as "there might be
   *  work", exactly like worktreeHasUnintegratedWork does today. */
  aheadOfBase: number | null;
  /** true = must not be removed. */
  preserved: boolean;
  /** ASTRAL only — git never has an async op that can be left running/interrupted. */
  pending: Array<{ op: string; opId: string; state: 'interrupted' | 'running' }>;
}

export interface ReleaseResult { removed: boolean; preserved: boolean; detail: string }

export interface SourceControlBackend {
  readonly id: BackendId;
  /** Never throws; no mutation. */
  health(repoPath: string): Promise<HealthReport>;
  allocateWorkspace(req: WorkspaceRequest, ctx: OpContext): Promise<Workspace>;
  /** Removes ONLY when status proves nothing unpreserved; otherwise preserves and
   *  says so. Never force on a dirty tree. */
  releaseWorkspace(ws: Workspace, ctx: OpContext): Promise<ReleaseResult>;
  /** Never throws; reports. */
  status(ws: Workspace): Promise<WorkspaceStatus>;
  // Optional capabilities: the git backend leaves every one of these undefined;
  // callers check `capabilities` from health() first, never call speculatively.
  checkpoint?(ws: Workspace, reason: string, ctx: OpContext): Promise<CheckpointResult>;
  createCut?(req: CutRequest, ctx: OpContext): Promise<Cut>;
  publish?(req: PublishRequest, ctx: OpContext): Promise<PublishResult>;
  /** Finishes or marks interrupted every op left 'running'. `recoverPending()`
   *  underneath is store-wide and not cheap by default (t-2054 profiling:
   *  seconds, scaling with store size) — `opts.ifCrashed` (ASTRAL commit
   *  c1970d6, Stanley/Kelly's gate) tells ASTRAL to decide for itself, under its
   *  own store lock, whether anything actually needs the full pass (a crash
   *  marker, an interrupted capture or publication) and skip cheaply otherwise.
   *  MSPC calls it exactly this way, once per process right after
   *  `selectBackend()` resolves (scm/astralCrashRecovery.ts) — no external
   *  heuristic needed any more; that module used to read ASTRAL's internal
   *  on-disk layout directly, which this contract option replaced.
   *  Optional and additive: an older ASTRAL that ignores `opts` simply does the
   *  full recovery every time, same as always — never a breaking change. git
   *  has none; this is ASTRAL-only plumbing. */
  recover?(repoPath: string, opts?: { ifCrashed?: boolean }): Promise<WorkspaceStatus['pending']>;
}

export type ScmErrorCode =
  | 'unavailable'       // package missing / failed to load  → auto: fallback BEFORE start; astral: error
  | 'incompatible'      // health.repo.compatible=false       → same as above
  | 'contract-mismatch' // contractVersion differs             → same as above
  | 'not-a-repo' | 'base-unresolved' | 'path-unsafe'
  | 'conflict' | 'remote-diverged' | 'rejected-remote'
  | 'interrupted'       // started, then crashed/aborted      → workspace preserved, NO fallback
  | 'internal';

export class ScmError extends Error {
  constructor(
    public code: ScmErrorCode,
    message: string,
    public opId?: string,
    public recoverable = true
  ) {
    super(message);
    this.name = 'ScmError';
  }
}
