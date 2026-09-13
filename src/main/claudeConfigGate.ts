/**
 * t-593 (stage 1) — before a claude starts, wait until its config file can be read.
 *
 * While a Claude Code Bash command runs in its sandbox, ~/.claude/.config.json sits on
 * the host as a 0-byte read-only placeholder, and it lingers for minutes. A claude that
 * starts then stops at "Configuration error — 1. Exit / 2. Reset" (see
 * src/shared/claudeConfigGuard.ts). The common case is that the placeholder is already
 * there when we spawn, so the spawn waits for it — retryDelay() steps: 3 s, 10 s, 30 s,
 * 30 s… — until the file is absent or valid JSON. Past `maxWaitMs` it returns anyway.
 *
 * READ ONLY: nothing here creates, edits or deletes the file. What a claude that still
 * meets the screen gets is stage 2 of t-593, a blocker in the one submit helper
 * (t-591b's src/shared/submitVerify.ts) — never a separate Enter path.
 * No electron / node-pty import: every effect is injected, so the ladder runs in tests.
 */
import { classifyClaudeConfig, configAllowsStart, retryDelay, type ClaudeConfigState } from '../shared/claudeConfigGuard';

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
  const maxWaitMs = deps.maxWaitMs ?? 5 * 60_000;
  const read = (): ClaudeConfigState => { try { return classifyClaudeConfig(deps.readConfig()); } catch { return 'invalid'; } };
  const t0 = now();
  let state = read();
  if (configAllowsStart(state)) return { state, waitedMs: 0 };
  deps.log({ kind: 'agent-spawn-config-wait', configPath, config: state });
  let attempt = 0;
  while (now() - t0 < maxWaitMs) {
    await sleep(retryDelay(attempt++));
    state = read();
    if (configAllowsStart(state)) {
      deps.log({ kind: 'agent-spawn-config-ready', configPath, config: state, waitedMs: now() - t0 });
      return { state, waitedMs: now() - t0 };
    }
  }
  deps.log({ kind: 'agent-spawn-config-wait-timeout', configPath, config: state, waitedMs: now() - t0 });
  return { state, waitedMs: now() - t0 };
}
