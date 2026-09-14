/**
 * t-593 (stage 1) — before a claude starts, wait until its config file can be read.
 *
 * While a Claude Code Bash command runs in its sandbox, ~/.claude/.config.json sits on
 * the host as a 0-byte read-only placeholder, and claude prefers that legacy path
 * whenever it exists. A claude that starts then stops at "Configuration error — 1. Exit
 * / 2. Reset" (see src/shared/claudeConfigGuard.ts).
 *
 * t-593e: the file is read every CONFIG_POLL_MS (1 s) up to `maxWaitMs` (5 min), and a
 * spawn only goes ahead after TWO reads CONFIG_CONFIRM_MS (500 ms) apart both say absent
 * or valid — the healthy start costs those 500 ms. The placeholder comes and goes in
 * seconds; the old 3/10/30 s back-off sampled it so rarely that it kept landing on it.
 * Past `maxWaitMs` it returns anyway (the restarter, configErrorRestart.ts, is the net).
 *
 * READ ONLY: nothing here creates, edits or deletes the file. What a claude that still
 * meets the screen gets is stage 2 of t-593, a blocker in the one submit helper
 * (t-591b's src/shared/submitVerify.ts) — never a separate Enter path.
 * No electron / node-pty import: every effect is injected, so the polling runs in tests.
 */
import {
  CONFIG_CONFIRM_MS, CONFIG_GATE_MAX_WAIT_MS, CONFIG_POLL_MS, classifyClaudeConfig, configAllowsStart, type ClaudeConfigState
} from '../shared/claudeConfigGuard';

export type GateEvent = Record<string, unknown> & { kind: string };

export async function gateClaudeConfig(
  configPath: string,
  deps: {
    /** Raw bytes of the config file, or null when it does not exist. READ ONLY. */
    readConfig: () => Uint8Array | null;
    log: (e: GateEvent) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    maxWaitMs?: number;
  }
): Promise<{ state: ClaudeConfigState; waitedMs: number }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxWaitMs = deps.maxWaitMs ?? CONFIG_GATE_MAX_WAIT_MS;
  const read = (): ClaudeConfigState => { try { return classifyClaudeConfig(deps.readConfig()); } catch { return 'invalid'; } };
  /** An OK read, confirmed by a second one CONFIG_CONFIRM_MS later: the state to start
   *  with, or the state that spoiled it. */
  const confirm = async (): Promise<{ ok: boolean; state: ClaudeConfigState }> => {
    await sleep(CONFIG_CONFIRM_MS);
    const again = read();
    return { ok: configAllowsStart(again), state: again };
  };
  const t0 = now();
  let state = read();
  if (configAllowsStart(state)) {
    const c = await confirm();
    if (c.ok) return { state: c.state, waitedMs: now() - t0 };
    state = c.state;
  }
  deps.log({ kind: 'agent-spawn-config-wait', configPath, config: state });
  while (now() - t0 < maxWaitMs) {
    await sleep(CONFIG_POLL_MS);
    state = read();
    if (!configAllowsStart(state)) continue;
    const c = await confirm();
    if (c.ok) {
      deps.log({ kind: 'agent-spawn-config-ready', configPath, config: c.state, waitedMs: now() - t0 });
      return { state: c.state, waitedMs: now() - t0 };
    }
    state = c.state;
  }
  deps.log({ kind: 'agent-spawn-config-wait-timeout', configPath, config: state, waitedMs: now() - t0 });
  return { state, waitedMs: now() - t0 };
}
