/**
 * t-2138 (B): the installed Codex CLI's live model list, as fetched from main (codex:liveModels).
 * Its own module so the pickers can refresh it without widening store/config's export surface
 * (which several render tests stub with a fixed export list).
 */
import type { LiveCodexCatalog } from '@shared/codexModels';

let codexLive: LiveCodexCatalog | null = null;

/** The (translated) label suffix for a Codex model the installed CLI does not list. Set by the
 *  renderer entry, which owns i18n — this module and store/config stay i18n-free (both are
 *  loaded bare by node tests). Empty until set: no suffix rather than an untranslated one. */
let needsUpdateSuffix = '';
export function setCodexNeedsUpdateSuffix(s: string): void { needsUpdateSuffix = s; }
export function codexNeedsUpdateSuffix(): string { return needsUpdateSuffix; }

export function codexLiveCatalog(): LiveCodexCatalog | null {
  return codexLive;
}

/** Fetch the installed Codex CLI's model list. Pickers call it when they open, then re-render.
 *  Resolves true when the list changed. Never throws (no IPC method, no CLI ⇒ stays null). */
export async function refreshCodexLiveModels(): Promise<boolean> {
  try {
    const api = (globalThis as { window?: { cth?: { codexLiveModels?: () => Promise<LiveCodexCatalog | null> } } }).window?.cth;
    const next = (await api?.codexLiveModels?.()) ?? null;
    const changed = JSON.stringify(next) !== JSON.stringify(codexLive);
    codexLive = next;
    return changed;
  } catch { return false; }
}
