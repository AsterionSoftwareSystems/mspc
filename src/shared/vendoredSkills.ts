/**
 * t-762 B3 — which bundled skill folders an agent is given at spawn.
 *
 * Until now `copyBundledSkills` copied `resources/skills/` whole, on every spawn, into every agent's
 * `.claude/skills/`. That was the right behaviour while everything in there was ours, but the curated
 * catalog (t-762 B1) adds THIRD-PARTY skills to the same directory, and a third-party skill that ships
 * inside the app is, without this, installed on every agent on the floor the moment the app updates —
 * with nobody having chosen it. A bundled skill cannot be uninstalled either: the next spawn copies it
 * back. So "present in resources" must stop meaning "given to every agent".
 *
 * The rule, mirroring the MCP default bundle next door (buildDefaultMcpServers):
 *
 *   - a folder that is NOT a vendored catalog item is copied, exactly as before. These are the app's
 *     own shipped skills; this card does not change what agents get today.
 *   - a folder that IS one is copied ONLY on an explicit `enabled: true` from the user's config. Not a
 *     default, not a truthy value, not "the key is present" — the same shape the MCP catalog uses for
 *     its write/secret tier, and for the same reason: a partial or hand-edited config must not be able
 *     to arm something the user never turned on.
 *
 * And the mirror image, which is the half that is easy to forget: a vendored skill that is turned OFF
 * after having been on must LEAVE the agents it was copied into. Otherwise "off" only means "no longer
 * refreshed", the folder stays on disk, and the agent keeps loading it forever — an uninstall that does
 * not uninstall. Only names this module knows to be vendored items are ever removed, so a user's own
 * skill folder that happens to sit in the same directory is never touched.
 */

/** The identity of one vendored catalog item as the copier needs it. */
export interface VendoredSkill {
  /** The catalog entry id — the key the user's consent is stored under. */
  id: string;
  /** The folder name it occupies inside resources/skills (and inside an agent's .claude/skills). */
  dirName: string;
}

/** The consent map from config (`skillDefaults`), keyed by catalog entry id. */
export type SkillConsent = { [id: string]: { enabled: boolean } } | undefined;

/**
 * The folder name a catalog entry occupies: the last segment of its path, or its title when the repo
 * root itself is the skill (`path: ''`, e.g. nidhinjs/prompt-master). Returns null when neither yields
 * a name this app would create a folder for — such an entry is not copyable and is left out of the
 * plan rather than guessed at.
 */
export function vendoredDirName(entry: { path: string; title: string }): string | null {
  const fromPath = entry.path.split('/').filter(Boolean).pop() ?? '';
  const raw = fromPath || entry.title;
  const base = raw.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(base) || base.includes('..')) return null;
  return base;
}

/**
 * What to do with one folder found in the bundled skills directory.
 *
 * 'copy' — ours, or a vendored item the user turned on.
 * 'skip' — a vendored item that is off: not copied, and removed from the agent if an earlier spawn
 *          (or an earlier answer to this same question) left it there.
 */
export function bundledSkillAction(
  dirName: string,
  vendored: ReadonlyMap<string, string>,
  consent: SkillConsent
): 'copy' | 'skip' {
  const id = vendored.get(dirName);
  if (id === undefined) return 'copy';
  return consent?.[id]?.enabled === true ? 'copy' : 'skip';
}

/** dirName -> catalog id for every vendored entry that has a usable folder name. */
export function vendoredSkillIndex(
  entries: ReadonlyArray<{ id: string; path: string; title: string; delivery: string }>
): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entries) {
    if (e.delivery !== 'vendored') continue;
    const dir = vendoredDirName(e);
    if (dir) out.set(dir, e.id);
  }
  return out;
}
