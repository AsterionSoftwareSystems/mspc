/**
 * t-731 S1: the hive's git commit, off the Electron main thread.
 *
 * HiveManager.commit() used to run `git add -A` + `git commit` through spawnSync (8 s kill timeout) on the main thread
 * for every message, tasks edit, register and session capture. t-729: a 119 MiB untracked file could not be deflated in
 * 8 s, so git was killed, nothing was saved and the next commit started over (68 attempts, app 88 % blocked for 14 min).
 *
 * This module is the asynchronous replacement, kept free of Electron and of a hard-wired git so it is unit-testable
 * with a fake runner and a fake clock:
 *  - ONE run at a time (no index.lock races among our own runs), spawned asynchronously (main never waits);
 *  - trailing debounce with a max wait: N requests become one `add -A` + one `commit`, subject = first message
 *    plus "(+N more)", body = every message, so the audit trail keeps each event name;
 *  - a write that has started is NEVER killed on a short timer: only a 5 min watchdog bounds a true hang, followed by
 *    exponential backoff so a bad path cannot become an attempt storm;
 *  - every run is logged as { kind:'commit', mode:'async', ms, result, ok, attempts, msg, coalesced, queuedMs }.
 *
 * Every caller writes its files BEFORE requesting a commit, so a late or skipped commit loses no data: the next
 * `add -A` stages everything. The commit is history, not durability.
 */

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
  /** The watchdog killed it. */
  timedOut?: boolean;
}

/** Runs git with `args` in `cwd`; must speak English (LC_ALL=C), see the note at the classification below. */
export type GitRunner = (args: string[], cwd: string, timeoutMs: number) => Promise<GitResult>;

export type CommitResult = 'committed' | 'nothing' | 'gave-up';

export interface CommitterDeps {
  root: () => string | null;
  runGit: GitRunner;
  clearStaleLock: (root: string) => void;
  /** Runs once, on the first run, and is AWAITED before any `add` (the one-time untrack pass and the per-agent ignore
   *  files, which keep each inbox/ out of the repo). Async so its git calls never block main either. */
  beforeFirstRun?: (root: string) => void | Promise<void>;
  log: (event: Record<string, unknown>) => void;
  /** t-761 (c): does the ledger exist in the worktree right now? Injected rather than read here so
   *  this module keeps its single filesystem dependency (none) and the guard is testable without
   *  racing a real writer. Default: the file is assumed present, which disables the guard. */
  ledgerExists?: (root: string) => boolean;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  sleep: (ms: number) => Promise<void>;
  /** Monotonic milliseconds. */
  now: () => number;
  debounceMs?: number;
  expediteMs?: number;
  maxWaitMs?: number;
  watchdogMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  maxAttempts?: number;
}

/** The watchdog: the longest a single git call may run before it is killed as hung. */
export const COMMIT_WATCHDOG_MS = 5 * 60_000;
/** Normal history cadence: coalesce bursts for 30 s, but never postpone a busy hive beyond 60 s. */
export const HIVE_COMMIT_DEBOUNCE_MS = 30_000;
export const HIVE_COMMIT_MAX_WAIT_MS = 60_000;
/** An index.lock older than this, with no live git in the repo, is abandoned. It must exceed the watchdog: with no short
 *  kill, a LIVE long commit's lock crosses 10 s while git is still writing (its mtime does not advance), so the old
 *  10 s rule would delete a lock that is in use. Only sync mode, which kills git at 8 s, may keep 10 s (Kelly's review). */
export const ASYNC_STALE_LOCK_MS = COMMIT_WATCHDOG_MS + 60_000;
export function isStaleLock(ageMs: number, thresholdMs: number, liveGit: boolean): boolean {
  return ageMs > thresholdMs && !liveGit;
}

const MAX_PENDING_MESSAGES = 500;
const MAX_BODY_CHARS = 60_000;

/**
 * t-813: top-level paths `add -A` must NEVER stage, and — same list, on purpose (god's decision on
 * Jim's gate note) — the ones a local, still-dirty change under is worth REPORTING. The router's job
 * is the narrow one — keep message/task/registry/memory STATE consistent — not act as a general
 * "commit everything" wrapper for a human's own code. On 2026-09-23 this swept an agent's in-progress
 * edits to `bin/update-mspc.sh` into 5 unattributed "hive: routed N message(s)" commits before the
 * agent could commit them on their own branch (t-812's own report). `bin/` and `release/` are
 * executable code; `doctrine/` is hand-authored reference material — none of the three wants a
 * per-message commit from the router.
 *
 * PROTOCOL.md/COMMANDS.md are deliberately NOT here (R1 of this fix excluded them too; god reverted
 * that on Jim's R1 gate note): measured on the real floor, both are already tracked and the app's own
 * regeneration is byte-identical day to day — excluding them would only matter the day their CONTENT
 * actually changes (a new god, a template update), and god's call is that auto-committing that real
 * change is the CORRECT behaviour to keep, not something to silence.
 *
 * `bin/` IS reported (not silenced) even though it also holds CLI hook shims the app regenerates on
 * every hive open (cth-hook.cjs, hive-proxy.cjs, hive-node, agy-hook.cjs, grok-hook.cjs, runtime): a
 * shim that regenerates to DIFFERENT bytes needs to be visible, per god's call, not swallowed forever —
 * and measured on the real floor, that regeneration is normally byte-identical (so `bin/` is not
 * perpetually dirty in practice; a fresh, never-yet-committed hive is the one case where it would be,
 * which is exactly the case where a human's own first commit should see it too).
 *
 * Exported so HiveManager.commitSync() (the sync fallback path) uses the exact same list for both
 * staging and reporting — the two commit paths, and the two purposes, must never drift apart.
 */
export const HIVE_COMMIT_EXCLUDED_PATHS = ['bin', 'release', 'doctrine'];

/** `git add -A -- <this>` stages everything except HIVE_COMMIT_EXCLUDED_PATHS. */
export function addAllPathspec(): string[] {
  return ['.', ...HIVE_COMMIT_EXCLUDED_PATHS.map((p) => `:(exclude)${p}`)];
}

/** Parses `git status --porcelain -- HIVE_COMMIT_EXCLUDED_PATHS` output into the distinct top-level
 *  excluded names that have a local change (staged or not) — e.g. `M  bin/update-mspc.sh` -> `bin`.
 *  Exported so hive.ts's sync path can share this parsing, not just the path list. */
export function excludedDirtyTopLevel(statusPorcelain: string): string[] {
  const names = new Set<string>();
  for (const line of statusPorcelain.split('\n')) {
    const p = line.slice(3); // porcelain: 2-char status + space, then the path
    if (!p) continue;
    const top = p.split('/')[0];
    if (HIVE_COMMIT_EXCLUDED_PATHS.includes(top)) names.add(top);
  }
  return [...names].sort();
}

export class HiveCommitter {
  private readonly debounceMs: number;
  private readonly expediteMs: number;
  private readonly maxWaitMs: number;
  private readonly watchdogMs: number;
  private readonly backoffMinMs: number;
  private readonly backoffMaxMs: number;
  private readonly maxAttempts: number;

  private pending: string[] = [];
  private pendingTotal = 0; // includes messages beyond MAX_PENDING_MESSAGES, which are counted but not kept
  private firstRequestAt: number | null = null;
  private expedited = false;
  private timer: unknown = null;
  private running = false;
  private started = false;
  private closed = false;
  private failures = 0;
  private notBefore = 0;
  private idleWaiters: Array<() => void> = [];
  /** t-813: the last excluded-paths summary actually logged ("" = none dirty), so a long-lived change
   *  under bin/ etc. is reported ONCE when it (or its exact set of dirty names) appears, never once
   *  per run while it stays the same. Clearing back to none is silent — there is nothing for a human
   *  to act on there. */
  private lastExcludedLogged = '';

  constructor(private readonly deps: CommitterDeps) {
    this.debounceMs = deps.debounceMs ?? HIVE_COMMIT_DEBOUNCE_MS;
    // Task/usage writes remain versioned, but they share the same batching
    // floor: "expedite" may preserve scheduling priority without restoring the
    // hundreds-of-commits-per-day behaviour this debounce replaces.
    this.expediteMs = deps.expediteMs ?? HIVE_COMMIT_DEBOUNCE_MS;
    this.maxWaitMs = deps.maxWaitMs ?? HIVE_COMMIT_MAX_WAIT_MS;
    this.watchdogMs = deps.watchdogMs ?? COMMIT_WATCHDOG_MS;
    this.backoffMinMs = deps.backoffMinMs ?? 60_000;
    this.backoffMaxMs = deps.backoffMaxMs ?? 15 * 60_000;
    this.maxAttempts = deps.maxAttempts ?? 5;
  }

  /** Record a commit request and (re)schedule the run. Never blocks, never throws. */
  request(message: string, opts: { expedite?: boolean } = {}): void {
    if (this.closed) return;
    if (this.pending.length < MAX_PENDING_MESSAGES) this.pending.push(message);
    this.pendingTotal++;
    const t = this.deps.now();
    if (this.firstRequestAt === null) this.firstRequestAt = t;
    if (opts.expedite) this.expedited = true; // stays until the run: a later ordinary request must not undo it
    this.schedule(this.expedited ? this.expediteMs : this.debounceMs);
  }

  /** Quit: drop the queue and refuse everything from now on, so an aborted run cannot go on to spawn another git. */
  close(): void {
    this.closed = true;
    this.takePendingMessages();
    this.wake();
  }

  hasPending(): boolean { return this.pendingTotal > 0; }
  isRunning(): boolean { return this.running; }

  /** Take the queued messages without running git (the synchronous quit path commits them itself). */
  takePendingMessages(): string[] {
    this.clearTimer();
    const taken = this.pending;
    this.pending = [];
    this.pendingTotal = 0;
    this.firstRequestAt = null;
    this.expedited = false;
    return taken;
  }

  /** Run whatever is queued now, ignoring the debounce and any backoff, and wait for it. false = timed out. */
  async flush(timeoutMs: number): Promise<boolean> {
    const deadline = this.deps.now() + timeoutMs;
    for (;;) {
      this.clearTimer();
      if (!this.running && this.pendingTotal === 0) return true;
      if (!this.running) void this.run();
      const remaining = deadline - this.deps.now();
      if (remaining <= 0) return false;
      // A cancellable timeout, not deps.sleep: a raced sleep would leave its timer pending after flush() returned.
      let timeout: unknown = null;
      await Promise.race([
        new Promise<void>((res) => { this.idleWaiters.push(res); }),
        new Promise<void>((res) => { timeout = this.deps.setTimer(res, remaining); })
      ]);
      this.deps.clearTimer(timeout);
      if (this.deps.now() >= deadline && (this.running || this.pendingTotal > 0)) return false;
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) { this.deps.clearTimer(this.timer); this.timer = null; }
  }

  /** Trailing debounce, capped by the max wait measured from the FIRST request, and never before a backoff ends. */
  private schedule(delayMs: number): void {
    if (this.running) return; // run() reschedules itself when it finishes
    const t = this.deps.now();
    let due = t + delayMs;
    if (this.firstRequestAt !== null) due = Math.min(due, this.firstRequestAt + this.maxWaitMs);
    due = Math.max(due, this.notBefore);
    this.clearTimer();
    this.timer = this.deps.setTimer(() => { this.timer = null; void this.run(); }, Math.max(0, due - t));
  }

  /** t-761 (c): `add -A` stages a DELETED tasks.json like any other change, and the commit then
   *  removes the ledger from HEAD — the very copy readTasksLedger restores from. On 2026-09-19 that
   *  turned one bad read into a floor with no board AND no way back: `git show HEAD:tasks.json` came
   *  back empty exactly when it was needed. History has no business learning that the board vanished,
   *  so that one path is unstaged and everything else commits as usual. The check costs nothing in the
   *  normal case: if the file is there, no git runs at all. */
  private async keepLedgerInHistory(root: string, missingBefore: boolean): Promise<boolean> {
    try {
      if (!missingBefore && this.deps.ledgerExists?.(root) !== false) return true; // no git at all in the normal case
      const staged = await this.deps.runGit(['diff', '--cached', '--name-status', '--', 'tasks.json'], root, this.watchdogMs);
      // R2/MED (Ryan): a diff that FAILED cannot say there is no deletion. Treating "I could not check"
      // as "nothing to do" is fail-open, which is exactly what this guard exists to prevent.
      if (!staged.ok) return false;
      if (!/^D[\s\t]/m.test(staged.out)) return true;
      const reset = await this.deps.runGit(['reset', '-q', '--', 'tasks.json'], root, this.watchdogMs);
      this.deps.log({ kind: 'tasks-deletion-unstaged', ok: reset.ok });
      // R1/M1: a failed reset used to be logged and then ignored, and the commit that followed cemented
      // the deletion anyway. Report it instead and let the caller refuse to commit.
      return reset.ok;
    } catch { return false; }
  }

  /** t-813: after staging/committing everything EXCEPT HIVE_COMMIT_EXCLUDED_PATHS, check whether any of
   *  those excluded paths still has a local change — logged ONCE (not every run) when the set of dirty
   *  top-level names first appears or changes to a different set, never spammed while it stays the same.
   *  Clearing back to none is silent, on purpose (nothing for a human to act on there). Best-effort: a
   *  failed status check is silently skipped, never blocks or fails the commit. */
  private async reportExcludedChanges(root: string): Promise<void> {
    try {
      const status = await this.deps.runGit(['status', '--porcelain', '--', ...HIVE_COMMIT_EXCLUDED_PATHS], root, this.watchdogMs);
      if (!status.ok) return;
      const dirty = excludedDirtyTopLevel(status.out);
      const summary = dirty.join(',');
      if (summary === this.lastExcludedLogged) return;
      this.lastExcludedLogged = summary;
      if (dirty.length) this.deps.log({ kind: 'commit-excluded', paths: dirty });
    } catch { /* best-effort, never blocks the commit */ }
  }

  private async run(): Promise<void> {
    if (this.running || this.pendingTotal === 0) return;
    const root = this.deps.root();
    if (!root) { this.takePendingMessages(); this.wake(); return; }
    this.running = true;
    const total = this.pendingTotal;
    const batch = this.pending;
    const queuedMs = this.firstRequestAt === null ? 0 : this.deps.now() - this.firstRequestAt;
    this.pending = [];
    this.pendingTotal = 0;
    this.firstRequestAt = null;
    this.expedited = false;

    const t0 = this.deps.now();
    let attempts = 0;
    let result: CommitResult = 'gave-up';
    let timedOut = false;
    let error: string | undefined;
    try {
      if (!this.started) {
        // Maintenance may need the index (today: the one-time transient-file
        // untrack), so stale-lock recovery has to precede it rather than only
        // the later add/commit loop. A live/fresh lock remains in place and the
        // maintenance pass then fails closed.
        this.deps.clearStaleLock(root);
        await this.deps.beforeFirstRun?.(root);
        // Latch only after success. If maintenance throws, this run commits
        // nothing and the next request retries the whole first pass.
        this.started = true;
      }
      const subject = total > 1 ? `${batch[0]} (+${total - 1} more)` : batch[0];
      const body = total > 1 ? batch.join('\n').slice(0, MAX_BODY_CHARS) : '';
      for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
        if (this.closed) break;
        attempts = attempt + 1;
        this.deps.clearStaleLock(root);
        // t-761 R1/M1: captured BEFORE the add. A ledger that reappears between the add and the check
        // leaves the DELETION in the index while the worktree looks healthy, and deciding from the
        // worktree alone would wave that commit through.
        const missingBefore = this.deps.ledgerExists?.(root) === false;
        const add = await this.deps.runGit(['add', '-A', '--', ...addAllPathspec()], root, this.watchdogMs);
        if (add.timedOut) { timedOut = true; break; }
        if (add.ok && !(await this.keepLedgerInHistory(root, missingBefore))) {
          this.deps.log({ kind: 'tasks-deletion-unstage-failed', mode: 'async' });
          break; // do NOT commit a staged deletion of the ledger; the request stays queued
        }
        const commit = await this.deps.runGit(['commit', '-q', '-m', subject, ...(body ? ['-m', body] : [])], root, this.watchdogMs);
        if (commit.timedOut) { timedOut = true; break; }
        if (commit.ok) { result = 'committed'; break; }
        // The runner speaks C (LC_ALL=C). Under es_AR git says "nada para hacer commit" and this never matched (S0 finding).
        if (/nothing to commit/i.test(commit.out + commit.err)) { result = 'nothing'; break; }
        if (!add.ok || /(index|HEAD)\.lock/i.test(commit.err)) { await this.deps.sleep(50 * (attempt + 1)); continue; }
        break; // a non-lock failure: give up quietly, the next request retries
      }
      // t-813: report (once, not every run) local changes this router deliberately left untouched.
      await this.reportExcludedChanges(root);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      const event: Record<string, unknown> = {
        kind: 'commit', mode: 'async', ms: Math.round(this.deps.now() - t0), result, ok: result !== 'gave-up',
        attempts, msg: (batch[0] ?? '').slice(0, 60), coalesced: total, queuedMs: Math.round(queuedMs)
      };
      if (timedOut) event.timedOut = true;
      if (error) event.error = error.slice(0, 200);
      try { this.deps.log(event); } catch { /* logging must never break the committer */ }
      if (result === 'gave-up') {
        this.failures++;
        // A hang backs off at once (the storm this exists to stop); an ordinary failure (a few seconds of index.lock
        // contention) only once it repeats, so one bad moment does not delay history by a minute.
        const exponent = timedOut ? this.failures - 1 : this.failures - 2;
        if (exponent >= 0) this.notBefore = this.deps.now() + Math.min(this.backoffMaxMs, this.backoffMinMs * 2 ** exponent);
      } else {
        this.failures = 0;
        this.notBefore = 0;
      }
      this.running = false;
      if (this.pendingTotal > 0) this.schedule(this.expedited ? this.expediteMs : this.debounceMs);
      this.wake();
    }
  }

  private wake(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }
}
