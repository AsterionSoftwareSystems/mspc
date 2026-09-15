/**
 * t-637 — an invalid claude config file is named at once, with its fix, where the operator and god look.
 *
 * The incident: a leaked Claude Code sandbox placeholder, ~/.claude/.config.json (0 bytes, mode 0444), kept every
 * new claude at "Configuration error". The pre-spawn gate (claudeConfigGate.ts) and the restarter
 * (configErrorRestart.ts) knew the path the whole time but said so only in log.jsonl and in the agent's own pane,
 * and the give-up archived the agent. This module turns their events into a DEGRADED badge on the agent's card and
 * a toast (UI language), plus ONE inform to god per config path per episode (English: it goes to god, not the UI).
 * Both are cleared when the file reads OK again.
 *
 * READ ONLY: readClaudeConfigFacts only stats and reads. Nothing here creates, edits, chmods or deletes the file.
 * No electron import: every effect is injected, so it runs in tests.
 */
import { readFileSync, statSync, type Stats } from 'node:fs';
import { configDetailBlocks, diagnoseClaudeConfig, type ClaudeConfigDiagnosis, type ClaudeConfigFacts } from '../shared/claudeConfigGuard';
import { mainT } from './i18n';

/** A stat and a read of the file, nothing else. */
export function readClaudeConfigFacts(path: string): ClaudeConfigFacts {
  let st: Stats;
  try { st = statSync(path); } catch { return { exists: false }; }
  let text: string | undefined;
  try { text = readFileSync(path, 'utf8'); } catch { text = undefined; }
  return { exists: true, size: st.size, mode: st.mode, text };
}

export function diagnoseConfigPath(path: string): ClaudeConfigDiagnosis {
  return diagnoseClaudeConfig(path, readClaudeConfigFacts(path));
}

/** The floor's words (the agent's badge and the toast), in the UI language: the file, its state, the legacy-path
 *  rule and the exact fix. */
export function configFloorText(name: string, d: ClaudeConfigDiagnosis): string {
  const v = { path: d.path, size: String(d.size ?? '?'), mode: d.mode ?? '?' };
  const detail = d.detail === 'empty' ? mainT('mainUi.configDetailEmpty', v)
    : d.detail === 'unreadable' ? mainT('mainUi.configDetailUnreadable', v) : mainT('mainUi.configDetailUnparsable', v);
  const fix = d.detail === 'empty' ? mainT('mainUi.configFixEmpty', v)
    : d.detail === 'unreadable' ? mainT('mainUi.configFixUnreadable', v) : mainT('mainUi.configFixUnparsable', v);
  return mainT('mainUi.configStuckNotice', { name, path: d.path, detail, fix });
}

/** God's inform: English, like every harness-to-god message. */
export function configGodInform(d: ClaudeConfigDiagnosis, agents: string[]): { subject: string; body: string } {
  const what = d.detail === 'empty' ? 'an EMPTY file' : d.detail === 'unreadable' ? 'UNREADABLE' : 'not valid JSON';
  const facts = [d.size !== null ? `${d.size} bytes` : '', d.mode ? `mode ${d.mode}` : ''].filter(Boolean).join(', ');
  const fix = d.detail === 'empty'
    ? `An empty file there is usually a leftover Claude Code sandbox placeholder: once no sandboxed command is running, remove it: rm ${d.path}`
    : d.detail === 'unreadable' ? `Make it readable: chmod u+r ${d.path}` : `Fix its JSON, or move it aside: mv ${d.path} ${d.path}.bak`;
  return {
    subject: `CLAUDE CONFIG BLOCKS SPAWNS: ${d.path} is ${what}`,
    body: [
      `${d.path} is ${what}${facts ? ` (${facts})` : ''}. Claude reads this legacy file BEFORE ~/.claude.json whenever it exists, so every new claude session stops at its "Configuration error" screen.`,
      `Agents held by it: ${agents.join(', ')}.`,
      fix,
      'The app only reads the file; it never edits, chmods or deletes it. A held agent starts again on its own once the file reads OK; one the restarter gave up on stays DISCONNECTED (not archived): respawn it.'
    ].join('\n')
  };
}

export interface ConfigNoticeDeps {
  /** READ-ONLY diagnosis of a path (diagnoseConfigPath in main). */
  diagnose: (path: string) => ClaudeConfigDiagnosis;
  /** The agent's DEGRADED badge + a toast, in the UI language. */
  notifyFloor: (agentId: string, d: ClaudeConfigDiagnosis) => void;
  clearFloor: (agentId: string) => void;
  informGod: (subject: string, body: string) => void;
  log: (e: Record<string, unknown> & { kind: string }) => void;
  nameOf: (agentId: string) => string;
}

/** Per config path: the agents it holds right now, and whether god was told in this episode. */
export class ClaudeConfigNotifier {
  private episodes = new Map<string, { agents: Set<string>; godTold: boolean }>();
  constructor(private d: ConfigNoticeDeps) {}

  /** The file keeps this agent's claude from starting: badge the agent (once), and tell god once per path per
   *  episode. A file that reads OK by now (a placeholder that just went away) tells nobody. */
  stuck(agentId: string, path: string): ClaudeConfigDiagnosis | null {
    const diag = this.d.diagnose(path);
    if (!configDetailBlocks(diag.detail)) return null;
    let ep = this.episodes.get(path);
    if (!ep) { ep = { agents: new Set(), godTold: false }; this.episodes.set(path, ep); }
    const fresh = !ep.agents.has(agentId);
    ep.agents.add(agentId);
    if (fresh) {
      try { this.d.notifyFloor(agentId, diag); } catch { /* best-effort */ }
      try { this.d.log({ kind: 'agent-spawn-config-diagnosis', agentId, configPath: path, detail: diag.detail, size: diag.size, mode: diag.mode }); } catch { /* best-effort */ }
    }
    if (!ep.godTold) {
      const m = configGodInform(diag, [...ep.agents].map((id) => `${this.d.nameOf(id)} (${id})`));
      try { this.d.informGod(m.subject, m.body); ep.godTold = true; } catch { /* not told: the next stuck agent tries again */ }
    }
    return diag;
  }

  /** The file reads OK again, from ANY agent's gate or restarter (Kelly's gate): that is a fact about the PATH, so the
   *  episode ends for every agent it held (their badges clear; one the restarter gave up on stays DISCONNECTED until
   *  respawned) and the next leak on the path tells god again. Returns the agents it released. */
  ok(agentId: string, path: string): string[] {
    const ep = this.episodes.get(path);
    if (!ep) return [];
    this.episodes.delete(path);
    const released = [...ep.agents];
    for (const id of released) { try { this.d.clearFloor(id); } catch { /* best-effort */ } }
    try { this.d.log({ kind: 'agent-spawn-config-cleared', configPath: path, by: agentId, released }); } catch { /* best-effort */ }
    return released;
  }

  /** A held agent torn down any other way than the config give-up (killed, archived, a natural exit) leaves every
   *  episode, and its badge goes with it; an episode left empty ends, so the next leak on its path tells god again. */
  forget(agentId: string): void {
    for (const [path, ep] of this.episodes) {
      if (!ep.agents.delete(agentId)) continue;
      try { this.d.clearFloor(agentId); } catch { /* best-effort */ }
      if (ep.agents.size === 0) this.episodes.delete(path);
    }
  }

  /** The agents this path holds right now. */
  heldBy(path: string): string[] {
    return [...(this.episodes.get(path)?.agents ?? [])];
  }
}
