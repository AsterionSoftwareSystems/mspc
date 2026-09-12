/**
 * t-535 (Jim's t-512 backlog item 12, B5): "who has what" for the Pro skills grid.
 *
 * An agent HAS a skill when the scan of its OWN cwd finds it (the bundled copy,
 * the user's ~/.claude/skills, or that cwd's project skills: main's
 * skillsPerCwd) and the skill belongs to the agent's own provider. A Claude
 * Code skill is instructions for the claude CLI, and an opencode agent never
 * reads it.
 *
 * Pure (no IPC, no DOM), so the rule is tested in node.
 */

export interface HolderSkill {
  name: string;
  provider: string;
}
export interface HolderAgent {
  id: string;
  cwd: string;
  provider: string;
}
export interface CwdScan {
  cwd: string;
  skills: HolderSkill[];
}

/** One card per (provider, name), case-insensitive: the SAME key listLocalSkills
 *  dedupes on, so the grid and the list agree on what counts as one skill. */
export function skillKey(s: HolderSkill): string {
  return `${s.provider}:${s.name.toLowerCase()}`;
}

/** skill key → ids of the agents that have it, in roster order. */
export function skillHolders(agents: readonly HolderAgent[], scans: readonly CwdScan[]): Map<string, string[]> {
  const byCwd = new Map<string, HolderSkill[]>();
  for (const scan of scans) byCwd.set(scan.cwd, [...(byCwd.get(scan.cwd) ?? []), ...scan.skills]);
  const out = new Map<string, string[]>();
  for (const a of agents) {
    for (const s of byCwd.get(a.cwd) ?? []) {
      if (s.provider !== a.provider) continue;
      const k = skillKey(s);
      const ids = out.get(k) ?? [];
      if (!ids.includes(a.id)) ids.push(a.id);
      out.set(k, ids);
    }
  }
  return out;
}
