/**
 * t-2138 (B): the Codex model picker = the app's static catalog MERGED with the installed CLI's
 * own live list, so new models appear without an app release, and models the app knows about
 * but the installed CLI does not are marked instead of silently failing at spawn.
 *
 * The live list is the CLI's `models_cache.json` (`codex debug models` reads the same catalog):
 * { client_version, fetched_at, models: [{ slug, display_name, visibility: 'list' | 'hide' }] }.
 * Codex refreshes it itself on start; main reads it (never a credential, never a network call).
 */

export interface LiveCodexModel {
  slug: string;
  display_name?: string;
  visibility?: string;
}

export interface LiveCodexCatalog {
  clientVersion: string | null;
  fetchedAt: string | null;
  models: LiveCodexModel[];
}

export interface PickerOption {
  id?: string;
  label: string;
  legacy?: boolean;
  /** The installed Codex CLI does not list this model: updating the CLI should make it work. */
  needsCliUpdate?: boolean;
}

/** Parse a models_cache.json body; null when it is not one. */
export function parseCodexModelsCache(raw: string): LiveCodexCatalog | null {
  try {
    const d = JSON.parse(raw) as { client_version?: unknown; fetched_at?: unknown; models?: unknown };
    if (!Array.isArray(d.models)) return null;
    const models = d.models
      .filter((m): m is LiveCodexModel => !!m && typeof (m as LiveCodexModel).slug === 'string')
      .map((m) => ({ slug: m.slug, ...(typeof m.display_name === 'string' ? { display_name: m.display_name } : {}), ...(typeof m.visibility === 'string' ? { visibility: m.visibility } : {}) }));
    return {
      clientVersion: typeof d.client_version === 'string' ? d.client_version : null,
      fetchedAt: typeof d.fetched_at === 'string' ? d.fetched_at : null,
      models
    };
  } catch { return null; }
}

/**
 * Merge. Static order first (the app's curated order and labels win), then live models the
 * catalog does not have, in the CLI's order. 'hide' models are never added. The "CLI default"
 * entry (no id) is always kept as is. With no live list the static list is returned unchanged.
 */
export function mergeCodexModels<T extends PickerOption>(staticList: readonly T[], live: LiveCodexCatalog | null, needsUpdateSuffix: string): PickerOption[] {
  if (!live || live.models.length === 0) return [...staticList];
  const listed = new Set(live.models.filter((m) => m.visibility !== 'hide').map((m) => m.slug));
  const known = new Set(live.models.map((m) => m.slug));
  const out: PickerOption[] = staticList.map((m) => {
    if (m.id === undefined || known.has(m.id)) return { ...m };
    // The static label may already carry its own "needs Codex CLI x+" note.
    const label = /needs Codex/i.test(m.label) ? m.label : `${m.label}${needsUpdateSuffix}`;
    return { ...m, label, needsCliUpdate: true };
  });
  const staticIds = new Set(staticList.map((m) => m.id).filter(Boolean));
  for (const m of live.models) {
    if (!listed.has(m.slug) || staticIds.has(m.slug)) continue;
    out.push({ id: m.slug, label: m.display_name || m.slug });
  }
  return out;
}

/** Of several caches (user home, each worker's CODEX_HOME), the one from the newest CLI, then
 *  the most recently fetched. */
export function pickNewestCatalog(cats: readonly LiveCodexCatalog[], compare: (a: string, b: string) => number): LiveCodexCatalog | null {
  let best: LiveCodexCatalog | null = null;
  for (const c of cats) {
    if (!best) { best = c; continue; }
    const v = compare(c.clientVersion ?? '0.0.0', best.clientVersion ?? '0.0.0');
    if (v > 0 || (v === 0 && (c.fetchedAt ?? '') > (best.fetchedAt ?? ''))) best = c;
  }
  return best;
}
