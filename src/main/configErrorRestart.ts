/**
 * t-593 stage 2 — a claude that still meets its "Configuration error" screen is
 * killed and started again, never answered.
 *
 * Stage 1 (claudeConfigGate.ts) keeps a claude from starting while its config file is
 * a sandbox placeholder; this is the net for the race where the placeholder appears
 * between that check and claude reading it. Answering is impossible by construction:
 * every automated Enter goes through t-591b's typeAndSubmit, whose SUBMIT_BLOCKERS
 * include configErrorBlocker (claudeConfigGuard.ts), so an Enter is never sent onto
 * that screen. This module only makes the agent come back:
 *
 *   - the start of a claude is watched (WATCH_MS, or until the first write reaches
 *     it); when the screen appears, `agent-spawn-config-error` is logged, a line in
 *     the agent's terminal says why, and that process is killed — its exit is owned
 *     here, so the PTY session (and its id) stays;
 *   - the config file is re-read at retryDelay() steps — 3 s, 10 s, 30 s, 30 s…; once
 *     it is absent or valid, the screen is cleared (the old dialog would otherwise keep
 *     every submit blocked) and the SAME command line starts again in the same session
 *     (`agent-spawn-config-retry`); the queue's blocked messages then go through;
 *   - after MAX_ATTEMPTS checks it gives up (`agent-spawn-config-gave-up`) and the
 *     session ends like any exited PTY.
 *
 * READ ONLY on the config file. No electron / node-pty import: every effect is
 * injected, so the whole ladder runs in tests with a fake process and clock.
 */
import {
  CONFIG_RESTART_MAX_ATTEMPTS, CONFIG_RESTART_WATCH_MS, ConfigScreenWatch, classifyClaudeConfig, configAllowsStart, retryDelay, type ClaudeConfigState
} from '../shared/claudeConfigGuard';

export const WATCH_MS = CONFIG_RESTART_WATCH_MS;
/** ~10 minutes of checks at the 30 s cadence before giving up (shared: god's boot loop
 *  is sized from it, t-593d). */
export const MAX_ATTEMPTS = CONFIG_RESTART_MAX_ATTEMPTS;

export type RestartEvent = Record<string, unknown> & { kind: string };

export interface RestartDeps {
  id: string;
  configPath: string;
  /** Raw bytes of the config file, or null when it does not exist. READ ONLY. */
  readConfig: () => Uint8Array | null;
  /** Kill the current claude process (its exit is then owned here). */
  killProc: () => void;
  /** Start claude again with the same command line, in the same session. */
  restart: () => void;
  /** Forget the old screen: the session's output tail and the terminal's rows. */
  clearScreen: () => void;
  /** A line in the agent's terminal (display only: never written to claude). */
  notice: (text: string) => void;
  log: (e: RestartEvent) => void;
  /** Gave up: end the session like a natural exit. */
  end: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

type State = 'watching' | 'waiting' | 'done';

export class ConfigErrorRestarter {
  private state: State = 'watching';
  private readonly watch = new ConfigScreenWatch();
  private startedAt: number;
  private attempt = 0;
  private timer: unknown = null;
  private killedPending = 0;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(private readonly d: RestartDeps) {
    this.now = d.now ?? Date.now;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.startedAt = this.now();
  }

  get currentState(): State { return this.state; }

  /** Every chunk the current claude prints. */
  onData(chunk: string): void {
    if (this.state !== 'watching' || !this.watch.isArmed) return;
    if (this.now() - this.startedAt > WATCH_MS) { this.watch.disarm(); return; }
    if (this.watch.feed(chunk)) this.hitScreen();
  }

  /** A write reached claude: it is past its start, so the watch ends (an agent that
   *  later prints these words while working is never touched). */
  noteWrite(): void {
    if (this.state === 'watching') this.watch.disarm();
  }

  /** The PTY's process exited. True = the claude killed here; the session must stay. */
  ownsExit(): boolean {
    if (this.killedPending > 0) { this.killedPending--; return true; }
    return false;
  }

  dispose(): void {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
    this.state = 'done';
  }

  private hitScreen(): void {
    this.state = 'waiting';
    this.watch.disarm();
    const config = this.configState();
    this.d.log({ kind: 'agent-spawn-config-error', ptyId: this.d.id, configPath: this.d.configPath, config, attempt: this.attempt });
    const wait = retryDelay(this.attempt);
    this.d.notice(`\r\n\x1b[33m[MSPC] Claude stopped at its "Configuration error" screen (${this.d.configPath} is ${config}). `
      + `Not answering it: Enter would pick "Exit". Starting claude again when the file is gone or valid (next check in ${Math.round(wait / 1000)}s)…\x1b[0m\r\n`);
    this.killedPending++;
    try { this.d.killProc(); } catch { /* already gone */ }
    this.timer = this.setTimer(() => this.check(), wait);
  }

  private check(): void {
    this.timer = null;
    if (this.state !== 'waiting') return;
    this.attempt++;
    const config = this.configState();
    if (configAllowsStart(config)) {
      this.d.log({ kind: 'agent-spawn-config-retry', ptyId: this.d.id, configPath: this.d.configPath, config, attempt: this.attempt });
      try { this.d.clearScreen(); } catch { /* best-effort */ }
      this.state = 'watching';
      this.startedAt = this.now();
      this.watch.rearm();
      try { this.d.restart(); } catch (e) {
        this.d.log({ kind: 'agent-spawn-config-error', ptyId: this.d.id, error: e instanceof Error ? e.message : String(e), attempt: this.attempt });
        this.state = 'waiting';
        this.timer = this.setTimer(() => this.check(), retryDelay(this.attempt));
      }
      return;
    }
    if (this.attempt >= MAX_ATTEMPTS) {
      this.d.log({ kind: 'agent-spawn-config-gave-up', ptyId: this.d.id, configPath: this.d.configPath, config, attempts: this.attempt });
      this.d.notice(`\r\n\x1b[31m[MSPC] ${this.d.configPath} stayed ${config}: claude was not started again. `
        + `Start the agent again once the file is gone.\x1b[0m\r\n`);
      this.state = 'done';
      this.d.end();
      return;
    }
    this.timer = this.setTimer(() => this.check(), retryDelay(this.attempt));
  }

  private configState(): ClaudeConfigState {
    try { return classifyClaudeConfig(this.d.readConfig()); } catch { return 'invalid'; }
  }
}
