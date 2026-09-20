/**
 * t-762 B3 — which skill folders an agent is given at spawn.
 *
 * copyBundledSkills() copied `resources/skills/` whole, on every spawn, into every agent's
 * `.claude/skills/`. Right while everything in there was ours; wrong the moment the curated catalog
 * (t-762 B1) adds THIRD-PARTY skills, because a bundled skill cannot be uninstalled — the next spawn
 * copies it back — so shipping one would install it on every agent with nobody having chosen it.
 *
 * WHAT MAKES A SKILL THIRD-PARTY IS WHERE IT SHIPS, NOT WHAT THE CATALOG SAYS.
 *
 * The first version of this file asked the catalog: a folder the catalog named was third-party, and
 * anything else was ours. Ryan's first pass on fa7bc2c showed that fails OPEN — a catalog that is
 * missing, unreadable or malformed yields an empty index, every vendored folder then reads as ours,
 * and the app copies third-party skills into every agent with no consent at all. The data that
 * answers "may this be installed without asking" must not be the data that can go missing.
 *
 * So the two kinds live in two directories:
 *   - `resources/skills/`      — OURS. Copied exactly as before; this card does not change what
 *                                agents have today.
 *   - `resources/skill-vendor/` — THIRD-PARTY, one folder per entry NAMED BY ITS CATALOG ID
 *                                (`skill-vendor/addyosmani.api-and-interface-design/`). Copied only
 *                                for an explicit `enabled: true`, and never when the catalog cannot be
 *                                read, because then there is no id to have consented to.
 *
 * The leaf is the catalog id, not the skill's own folder name, because the id is already the key the
 * validator and the UI use, and it is collision-proof by construction: `<owner>.<slug>`. Oscar measured
 * today's 47 vendored skills and found 47 distinct basenames, so the basename was not broken — it was
 * safe by luck, and two owners shipping an `api-design` would have had one silently overwrite the other,
 * breaking the very sha256 the digest exists to check. One key on disk, in the catalog and in the UI is
 * one thing fewer that can drift (god's call on Oscar's proposal, t-762 integration).
 *
 * And the mirror image, which is the half that is easy to forget: a vendored skill that is turned OFF
 * after having been on must LEAVE the agents it was copied into, or "off" only means "no longer
 * refreshed", the folder stays, and the agent keeps loading it forever.
 */

/** The consent map from config (`skillDefaults`), keyed by catalog entry id. */
export type SkillConsent = { [id: string]: { enabled: boolean } } | undefined;

/**
 * The folder one catalog entry occupies under `resources/skill-vendor`: its id. Returns null when the
 * id is not a name this app would create a folder for — such an entry is left out of the index rather
 * than guessed at, and an entry left out is an entry that cannot be installed.
 */
export function vendoredDirName(entry: { id: string }): string | null {
  const base = entry.id.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(base) || base.includes('..')) return null;
  return base;
}

/**
 * What to do with one folder found in the VENDORED directory. Everything there is third-party by
 * construction, so the only question is whether the user said yes to this one.
 *
 * 'copy'   — the catalog names it and the user turned that id on.
 * 'remove' — anything else: off, unnamed by the catalog (so there is no id consent could refer to),
 *            or a catalog that could not be read at all. All three mean the same thing to an agent —
 *            it must not have this skill — so they take the same action, which also takes back a copy
 *            an earlier spawn made.
 */
export function vendoredSkillAction(
  dirName: string,
  index: ReadonlyMap<string, string>,
  consent: SkillConsent
): 'copy' | 'remove' {
  const id = index.get(dirName);
  if (id === undefined) return 'remove';
  return consent?.[id]?.enabled === true ? 'copy' : 'remove';
}

/** dirName -> catalog id for every vendored entry that has a usable folder name. */
export function vendoredSkillIndex(
  entries: ReadonlyArray<{ id: string; delivery: string }>
): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entries) {
    if (e.delivery !== 'vendored') continue;
    const dir = vendoredDirName(e);
    if (dir) out.set(dir, e.id);
  }
  return out;
}
