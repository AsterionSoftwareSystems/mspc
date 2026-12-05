/**
 * t-2138 (A): a HARNESS-managed Codex CLI update.
 *
 * Codex's own updater cannot work for a hive worker: the CLI runs inside the agent's sandbox,
 * where its self-update fails ("could not create PATH aliases: Read-only file system"), and its
 * startup "update available" prompt is an interactive menu that refuses every nudge until a human
 * picks an option. So workers start with `check_for_update_on_startup = false` (hive.ts) and the
 * APP updates the CLI instead: from the main process (outside any agent sandbox), only while no
 * Codex agent is mid-turn, with every Codex agent stopped first — on Windows npm cannot replace
 * a codex.exe that is still running (the EBUSY that t-2029 hit for Claude) — and each one
 * respawned afterwards resuming its own session.
 *
 * This file holds the decisions only (no electron, no child processes), so they are testable.
 */

export const CODEX_NPM_PACKAGE = '@openai/codex';

/** "codex-cli 0.154.0" (or a bare "0.154.0") → "0.154.0". Null when no version is present. */
export function parseCodexVersion(out: string | null | undefined): string | null {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/.exec(out ?? '');
  return m ? m[0] : null;
}

/** Numeric compare of x.y.z (a pre-release suffix sorts below its release). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): [number[], string] => {
    const [core, pre = ''] = v.split('-', 2);
    return [core.split('.').map((n) => Number(n) || 0), pre];
  };
  const [ca, pa] = parse(a); const [cb, pb] = parse(b);
  for (let i = 0; i < 3; i++) { const d = (ca[i] ?? 0) - (cb[i] ?? 0); if (d) return d < 0 ? -1 : 1; }
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa < pb ? -1 : 1;
}

export interface CodexAgentState {
  agentId: string;
  name: string;
  /** No PTY output for the watchdog's idle window: between turns. */
  idle: boolean;
  /** Can be stopped and respawned in place (not an ephemeral worker / isolated worktree). */
  restartable: boolean;
}

export interface CodexUpdatePlan {
  action: 'none' | 'update' | 'wait';
  reason: string;
  /** Agents to stop before the install and respawn (resuming) after it. */
  restart: string[];
  /** Codex agents the update cannot restart (they keep running the old binary until respawned). */
  skipped: string[];
}

/** Decide whether to update now. Never interrupts a turn: any Codex agent mid-turn ⇒ 'wait'. */
export function planCodexUpdate(installed: string | null, latest: string | null, agents: readonly CodexAgentState[]): CodexUpdatePlan {
  const restart = agents.filter((a) => a.restartable).map((a) => a.agentId);
  const skipped = agents.filter((a) => !a.restartable).map((a) => a.agentId);
  if (!latest) return { action: 'none', reason: 'the latest Codex version could not be read (offline?)', restart: [], skipped: [] };
  if (installed && compareVersions(installed, latest) >= 0) return { action: 'none', reason: `Codex ${installed} is up to date`, restart: [], skipped: [] };
  const busy = agents.filter((a) => !a.idle).map((a) => a.name);
  if (busy.length) return { action: 'wait', reason: `waiting for ${busy.join(', ')} to finish the current turn`, restart, skipped };
  return { action: 'update', reason: installed ? `Codex ${installed} → ${latest}` : `installing Codex ${latest}`, restart, skipped };
}

/** The install argv (npm), pinned to the version that was shown to the human. */
export function codexInstallArgs(version: string): string[] {
  return ['install', '-g', `${CODEX_NPM_PACKAGE}@${version}`];
}
