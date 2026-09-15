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
 *   - t-593e: the config file is re-read every CONFIG_POLL_MS (1 s); once it is absent
 *     or valid AND still is CONFIG_CONFIRM_MS (500 ms) later, the screen is cleared (the
 *     old dialog would otherwise keep every submit blocked) and the SAME command line
 *     starts again in the same session (`agent-spawn-config-retry`); the queue's blocked
 *     messages then go through;
 *   - GIVE_UP_MS after the FIRST kill (a claude that meets the screen again after a
 *     restart does not reset it, so the whole thing stays bounded — god's boot loop is
 *     sized from configRestartBudgetMs(), t-593d) it gives up
 *     (`agent-spawn-config-gave-up`) and the session ends like any exited PTY.
 *
 * READ ONLY on the config file. No electron / node-pty import: every effect is
 * injected, so the whole ladder runs in tests with a fake process and clock.
 */
import {
  CONFIG_CONFIRM_MS, CONFIG_POLL_MS, CONFIG_RESTART_GIVE_UP_MS, CONFIG_RESTART_WATCH_MS, ConfigScreenWatch, classifyClaudeConfig, configAllowsStart,
  type ClaudeConfigState
} from '../shared/claudeConfigGuard';
import { mainT } from './i18n';

export const WATCH_MS = CONFIG_RESTART_WATCH_MS;
/** How long after the first kill the file is checked before giving up (shared: god's boot
 *  loop is sized from it, t-593d). */
export const GIVE_UP_MS = CONFIG_RESTART_GIVE_UP_MS;

/** t-590 S9: the notices are UI text, so they read in the UI language (`mainUi.config*`). The ANSI colour and
 *  the [MSPC] tag stay here; claude's own screen words ("Configuration error", "Exit") stay verbatim inside
 *  every translation, because that is what the user sees claude print. */
const STATE_KEY: Record<ClaudeConfigState, string> = {
  absent: 'mainUi.configStateAbsent', valid: 'mainUi.configStateValid', invalid: 'mainUi.configStateInvalid'
};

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
  /** t-637: the file stopped claude (its first screen hit), reads OK again (a retry), or the restarter gave up (just
   *  before the session ends). Main turns these into the floor notice, god's inform and the end state. */
  onConfigEvent?: (event: 'stuck' | 'ok' | 'gave-up') => void;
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
  /** t-593e: when the screen was first met; the give-up time counts from here. */
  private firstKillAt: number | null = null;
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
    const first = this.firstKillAt === null;
    if (first) this.firstKillAt = this.now();
    const config = this.configState();
    this.d.log({ kind: 'agent-spawn-config-error', ptyId: this.d.id, configPath: this.d.configPath, config, attempt: this.attempt });
    const screen = mainT('mainUi.configErrorScreen', { path: this.d.configPath, state: mainT(STATE_KEY[config]), seconds: Math.round(CONFIG_POLL_MS / 1000) });
    this.d.notice(`\r\n\x1b[33m[MSPC] ${screen}\x1b[0m\r\n`);
    if (first) this.event('stuck'); // t-637
    this.killedPending++;
    try { this.d.killProc(); } catch { /* already gone */ }
    this.timer = this.setTimer(() => this.check(), CONFIG_POLL_MS);
  }

  /** One read of the file: OK → confirm it CONFIG_CONFIRM_MS later; not OK → poll again, or give up. */
  private check(): void {
    this.timer = null;
    if (this.state !== 'waiting') return;
    this.attempt++;
    const config = this.configState();
    if (configAllowsStart(config)) { this.timer = this.setTimer(() => this.confirm(), CONFIG_CONFIRM_MS); return; }
    this.pollOrGiveUp(config);
  }

  /** The second read: still OK → start claude again; spoiled → keep polling. */
  private confirm(): void {
    this.timer = null;
    if (this.state !== 'waiting') return;
    const config = this.configState();
    if (!configAllowsStart(config)) { this.pollOrGiveUp(config); return; }
    this.d.log({ kind: 'agent-spawn-config-retry', ptyId: this.d.id, configPath: this.d.configPath, config, attempt: this.attempt, waitedMs: this.sinceFirstKill() });
    try { this.d.clearScreen(); } catch { /* best-effort */ }
    this.event('ok'); // t-637
    this.state = 'watching';
    this.startedAt = this.now();
    this.watch.rearm();
    try { this.d.restart(); } catch (e) {
      this.d.log({ kind: 'agent-spawn-config-error', ptyId: this.d.id, error: e instanceof Error ? e.message : String(e), attempt: this.attempt });
      this.state = 'waiting';
      this.pollOrGiveUp(config);
    }
  }

  private pollOrGiveUp(config: ClaudeConfigState): void {
    if (this.sinceFirstKill() >= GIVE_UP_MS) {
      this.d.log({ kind: 'agent-spawn-config-gave-up', ptyId: this.d.id, configPath: this.d.configPath, config, attempts: this.attempt, waitedMs: this.sinceFirstKill() });
      const gaveUp = mainT('mainUi.configGaveUp', { path: this.d.configPath, state: mainT(STATE_KEY[config]) });
      this.d.notice(`\r\n\x1b[31m[MSPC] ${gaveUp}\x1b[0m\r\n`);
      this.state = 'done';
      this.event('gave-up'); // t-637: before the session ends, so main can keep the agent instead of archiving it
      this.d.end();
      return;
    }
    this.timer = this.setTimer(() => this.check(), CONFIG_POLL_MS);
  }

  private event(e: 'stuck' | 'ok' | 'gave-up'): void {
    try { this.d.onConfigEvent?.(e); } catch { /* never throw out of the restarter */ }
  }

  private sinceFirstKill(): number {
    return this.firstKillAt === null ? 0 : this.now() - this.firstKillAt;
  }

  private configState(): ClaudeConfigState {
    try { return classifyClaudeConfig(this.d.readConfig()); } catch { return 'invalid'; }
  }
}
