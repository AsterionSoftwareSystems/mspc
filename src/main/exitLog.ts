/**
 * t-570: say WHY the main process exits.
 *
 * The dev fork died twice with no trace (02:30:44 and 03:20:44): its claude PTYs
 * ended, ~0.4 s later the main process was gone, and neither stdout nor the
 * hive's log.jsonl carried a `[quit]` line or any reason (t-569). This module
 * closes that gap. It records, to stdout AND to log.jsonl:
 *   - every quit phase (before-quit, will-quit, quit, exit) with WHO started the
 *     quit — a signal, the user's confirm, closing time, the last window closing,
 *     a relaunch, teardownAndQuit, or "app-quit" for a menu / Cmd-Q / OS quit
 *     with no earlier cause — plus the exit code and how many PTYs were alive;
 *   - render-process-gone / child-process-gone (reason, exitCode, type);
 *   - uncaughtException / unhandledRejection (still kept alive, now logged);
 *   - the moment the LAST PTY dies, with every PTY exit (code + signal) since the
 *     previous time none were alive. With no quit in progress that record says
 *     `initiator: 'none'` — the signature of the fork's death.
 * Every write is synchronous (the sinks are fs.writeSync and appendFileSync), so
 * a process about to vanish has already flushed its line. A native crash runs no
 * JS at all, so installExitLog also starts Electron's crash reporter with
 * uploadToServer:false: a minidump lands in a folder inside userData and there is
 * no submit URL anywhere, so nothing can leave the machine.
 *
 * Logged text is bounded and common token shapes are redacted; process-gone
 * details are copied field by field from an allowlist, never a URL.
 */

export type ExitInitiator =
  | 'signal'
  | 'user'
  | 'closing-time'
  | 'window-all-closed'
  | 'teardownAndQuit'
  | 'relaunch'
  | 'app-quit'
  // t-562r: the main loop ended with no before-quit and no recorded cause.
  | 'platform';

export type ExitPhase = 'before-quit' | 'will-quit' | 'quit' | 'exit';

export interface ExitLogSinks {
  /** Synchronous write of one line to stdout. */
  writeStdout: (line: string) => void;
  /** Synchronous append to the hive's log.jsonl (hive.appendLog uses appendFileSync). */
  appendLog: (event: Record<string, unknown>) => void;
  /** PTYs alive right now. */
  ptyCount: () => number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export interface PtyExitRecord {
  id: string;
  exitCode: number | null;
  signal: number | null;
  ts: number;
}

export interface ExitLog {
  /** Record what started the quit. The FIRST cause wins: what follows is consequence. */
  setInitiator(who: ExitInitiator, detail?: string): void;
  initiator(): { who: ExitInitiator; detail?: string } | null;
  phase(name: ExitPhase, exitCode?: number): void;
  processGone(kind: 'render-process-gone' | 'child-process-gone', details: unknown): void;
  fatal(kind: 'uncaughtException' | 'unhandledRejection', err: unknown): void;
  /** One PTY ended; `remaining` is how many are still alive after it. */
  ptyExit(id: string, exitCode: number | undefined, signal: number | undefined, remaining: number): void;
  /** window-all-closed, with what the guard decided and why (windowGuard.ts). */
  windowAllClosed(s: { allowQuit: boolean; livePtys: number; action: string; reason: string; lastLoss?: string | null }): void;
  /** A window was recreated or a renderer reloaded — or the cap was hit (`how: 'ask'`). */
  windowRecovery(s: { how: 'recreate' | 'reload' | 'ask'; trigger: string; attempt: number; adopted?: number }): void;
  /** A window stopped (or resumed) responding. */
  windowEvent(kind: 'unresponsive' | 'responsive', window: 'primary' | 'floor'): void;
  /** Top of teardownAndQuit: who called it (the initiator) and, when that is not
   *  known, the calling frame. */
  teardown(ptys: number, caller?: string): void;
}

const MAX_BATCH = 50;
const GONE_FIELDS = ['reason', 'exitCode', 'type', 'name', 'serviceName'] as const;

/** Mask the token shapes that most often ride along in an error message. */
export function redact(text: string): string {
  return text
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '$1-[redacted]')
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, 'xox?-[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{8,}/g, 'gh?_[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(api[_-]?key|token|secret|password|passwd|authorization)(\s*[=:]\s*)("?)[^\s"',;]+/gi, '$1$2$3[redacted]');
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function createExitLog(sinks: ExitLogSinks): ExitLog {
  const now = sinks.now ?? Date.now;
  let who: { who: ExitInitiator; detail?: string } | null = null;
  let lastFatal: { kind: string; ts: number } | null = null;
  const logged = new Set<ExitPhase>();
  let batch: PtyExitRecord[] = [];

  // Best-effort on both sinks: the exit path must never crash on its own logging.
  const emit = (line: string, event: Record<string, unknown>): void => {
    try { sinks.writeStdout(line); } catch { /* stdout gone */ }
    try { sinks.appendLog(event); } catch { /* hive log unavailable */ }
  };
  const ptyCount = (): number => {
    try { return sinks.ptyCount(); } catch { return -1; }
  };

  return {
    setInitiator(w, detail) {
      if (who) return;
      who = detail ? { who: w, detail } : { who: w };
    },

    initiator: () => who,

    phase(name, exitCode) {
      // quit and exit can each fire more than once on some paths; one line is enough.
      if ((name === 'quit' || name === 'exit') && logged.has(name)) return;
      logged.add(name);
      // A before-quit with no recorded cause is a menu / Cmd-Q / OS quit.
      if (name === 'before-quit' && !who) who = { who: 'app-quit' };
      const ptys = ptyCount();
      const initiator = who?.who ?? 'unknown';
      const event: Record<string, unknown> = { kind: 'main-exit', phase: name, initiator, ptys };
      if (who?.detail) event.detail = who.detail;
      if (typeof exitCode === 'number') event.exitCode = exitCode;
      if (lastFatal) event.lastFatal = lastFatal;
      emit(
        `[exit] ${name} initiator=${initiator}${who?.detail ? `(${who.detail})` : ''}`
          + `${typeof exitCode === 'number' ? ` exitCode=${exitCode}` : ''} ptys=${ptys}`,
        event
      );
    },

    processGone(kind, details) {
      const d = details && typeof details === 'object' ? (details as Record<string, unknown>) : {};
      const event: Record<string, unknown> = { kind };
      for (const f of GONE_FIELDS) {
        const v = d[f];
        if (typeof v === 'number') event[f] = v;
        else if (typeof v === 'string') event[f] = clip(v, 120);
      }
      const summary = GONE_FIELDS.filter((f) => f in event).map((f) => `${f}=${String(event[f])}`).join(' ');
      emit(`[exit] ${kind} ${summary}`, event);
    },

    fatal(kind, err) {
      const e = err instanceof Error ? err : null;
      const name = e?.name ?? typeof err;
      const message = clip(redact(e ? e.message : String(err)), 300);
      const stack = e?.stack ? clip(redact(e.stack.split('\n').slice(0, 8).join('\n')), 1200) : undefined;
      lastFatal = { kind, ts: now() };
      const event: Record<string, unknown> = { kind: 'main-fatal', which: kind, name, message };
      if (stack) event.stack = stack;
      emit(`[exit] ${kind} (kept alive): ${name}: ${message}`, event);
    },

    ptyExit(id, exitCode, signal, remaining) {
      batch.push({ id, exitCode: exitCode ?? null, signal: signal ?? null, ts: now() });
      if (batch.length > MAX_BATCH) batch = batch.slice(-MAX_BATCH);
      if (remaining > 0) return;
      const ptys = batch;
      batch = [];
      const initiator = who?.who ?? 'none';
      emit(
        `[exit] all PTYs dead (${ptys.length}): `
          + ptys.map((p) => `${p.id} code=${p.exitCode} sig=${p.signal}`).join(', ')
          + ` initiator=${initiator}`,
        { kind: 'all-ptys-dead', count: ptys.length, ptys, initiator }
      );
    },

    windowAllClosed({ allowQuit, livePtys, action, reason, lastLoss }) {
      const event: Record<string, unknown> = { kind: 'window-all-closed', action, reason, allowQuit, ptys: livePtys };
      if (lastLoss) event.lastLoss = lastLoss;
      emit(
        `[exit] window-all-closed action=${action} reason=${reason} allowQuit=${allowQuit} ptys=${livePtys}`
          + (lastLoss ? ` lastLoss=${lastLoss}` : ''),
        event
      );
    },

    windowRecovery({ how, trigger, attempt, adopted }) {
      const event: Record<string, unknown> = {
        kind: how === 'ask' ? 'window-recovery-capped' : 'window-recovered', how, trigger, attempt
      };
      if (typeof adopted === 'number') event.adopted = adopted;
      emit(
        how === 'ask'
          ? `[exit] window lost again after ${attempt} recoveries (${trigger}) — asking the user, agents kept`
          : `[exit] window ${how === 'recreate' ? 'recreated' : 'reloaded'} after ${trigger} (attempt ${attempt})`
            + (typeof adopted === 'number' ? ` adopted=${adopted}` : ''),
        event
      );
    },

    windowEvent(kind, window) {
      emit(`[exit] ${window} window ${kind}`, { kind: `window-${kind}`, window });
    },

    teardown(ptys, caller) {
      const initiator = who?.who ?? 'unknown';
      const event: Record<string, unknown> = { kind: 'teardown', initiator, ptys };
      if (who?.detail) event.detail = who.detail;
      const frame = caller ? clip(redact(caller), 200) : undefined;
      if (frame) event.caller = frame;
      emit(
        `[exit] teardownAndQuit initiator=${initiator}${who?.detail ? `(${who.detail})` : ''} ptys=${ptys}`
          + (frame ? ` caller=${frame}` : ''),
        event
      );
    }
  };
}

export interface ExitLogDeps {
  app: NodeJS.EventEmitter;
  proc: NodeJS.EventEmitter;
  crashReporter?: { start(options: { uploadToServer: boolean; compress?: boolean }): void };
  /** Where minidumps go — a folder inside userData. */
  crashDumpsDir?: () => string;
  /** app.setPath('crashDumps', dir) — must run before crashReporter.start. */
  setCrashDumpsPath?: (dir: string) => void;
  log: ExitLog;
  /** t-562r: run ONCE when the main loop ends with no recorded cause (so no
   *  before-quit either): a platform death, where teardownAndQuit never ran.
   *  Synchronous only — it runs in 'exit'. See platformExitHardPath. */
  onPlatformExit?: () => void;
}

/**
 * Start the local-only crash reporter and hook every exit-related event onto the
 * log. The listeners only log — none of them calls preventDefault, so the quit
 * flow in index.ts is unchanged — except that a quit/exit with no recorded cause
 * also runs onPlatformExit once (t-562r). Returns the crash-dump folder (null if the
 * reporter could not start; the event logging is installed either way).
 */
export function installExitLog(d: ExitLogDeps): { crashDumpsDir: string | null } {
  let dir: string | null = null;
  if (d.crashReporter && d.crashDumpsDir && d.setCrashDumpsPath) {
    try {
      dir = d.crashDumpsDir();
      d.setCrashDumpsPath(dir);
      // uploadToServer:false and no submit URL: the minidump stays on this machine.
      d.crashReporter.start({ uploadToServer: false, compress: true });
    } catch {
      dir = null;
    }
  }
  // t-562r: the main loop can end with no before-quit at all. Chromium's Wayland
  // fatal (KWin dropping the client, t-562q) goes straight to 'exit' and 'quit'.
  // Then no cause was recorded (a before-quit always records one, app-quit at
  // least) and teardownAndQuit never ran. Name it 'platform' and run the caller's
  // hard path once, before the phase is logged so the line carries the name.
  let platformHandled = false;
  const platformExit = (): void => {
    if (platformHandled || d.log.initiator()) return;
    platformHandled = true;
    d.log.setInitiator('platform', 'main loop ended without before-quit');
    try { d.onPlatformExit?.(); } catch { /* the exit path must never throw */ }
  };
  d.app.on('before-quit', () => d.log.phase('before-quit'));
  d.app.on('will-quit', () => d.log.phase('will-quit'));
  d.app.on('quit', (_e: unknown, code?: number) => { platformExit(); d.log.phase('quit', code); });
  d.proc.on('exit', (code?: number) => { platformExit(); d.log.phase('exit', code); });
  d.app.on('render-process-gone', (_e: unknown, _wc: unknown, details: unknown) =>
    d.log.processGone('render-process-gone', details));
  d.app.on('child-process-gone', (_e: unknown, details: unknown) =>
    d.log.processGone('child-process-gone', details));
  return { crashDumpsDir: dir };
}

/**
 * t-562r (Kelly's guard): the hard path for a platform exit. ORDER is the point:
 * the agent PTYs die BEFORE owner.lock is freed. A lock freed while those claude
 * sessions still live would let a fast relaunch take the hive and resume the SAME
 * sessionIds — two writers on one session. killPtys throwing means the PTY manager
 * does not exist yet (nothing to protect), so the lock is freed either way. Both
 * steps are synchronous: this runs in 'exit', where no timer or promise will.
 */
export function platformExitHardPath(steps: { killPtys: () => void; releaseLock: () => void }): () => void {
  return () => {
    try { steps.killPtys(); } catch { /* no PTY manager yet: nothing to kill */ }
    try { steps.releaseLock(); } catch { /* hive not up */ }
  };
}
