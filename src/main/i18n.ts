/**
 * Main-process translator — the one place main resolves a UI string.
 *
 * The app's i18n lives in the renderer (react-i18next, src/renderer/src/i18n),
 * and the current language lives in the renderer's localStorage, not in config.
 * So main has no way to KNOW the language on its own: the renderer TELLS it, over
 * `app:setLanguage` (preload `cth.setUiLanguage`, handler in index.ts). Until it
 * is told, main answers in English — the same fallback the renderer uses.
 *
 * There is ONE source of truth for the strings themselves. This module imports
 * the very same four locale JSONs the renderer imports; electron-vite/rollup
 * inlines them into the main bundle at build time, so the strings are present in
 * dev AND in a packaged app with no runtime file path to resolve. Copying the
 * JSON — or reading it off disk at runtime — would let main and the renderer
 * drift, and the copy is the one nobody would notice going stale.
 *
 * Deliberately tiny and dependency-free (no electron import): that keeps it
 * unit-testable straight from node with `require`, and keeps a full i18next in
 * the renderer where the React tree needs its reactivity — main only ever needs
 * a string.
 *
 * Adding a language: register its JSON in RESOURCES with the exact code the
 * renderer's LANGUAGES uses (src/renderer/src/i18n/index.ts). Nothing else here
 * changes — lookup and fallback are code-shape, not per-language.
 */
import en from '../renderer/src/i18n/locales/en.json';
import esAR from '../renderer/src/i18n/locales/es-AR.json';
import ar from '../renderer/src/i18n/locales/ar.json';
import zhCN from '../renderer/src/i18n/locales/zh-CN.json';

/** The four shipped locales, keyed by the SAME codes the renderer registers. */
const RESOURCES: Record<string, unknown> = {
  en,
  'es-AR': esAR,
  ar,
  'zh-CN': zhCN
};

/** The fallback, and the one code we are certain has every key. */
const FALLBACK = 'en';

/** What the renderer last told us the user picked; 'en' until it does. */
let current = FALLBACK;

/**
 * Point main at a language. A code we do not ship is ignored (main stays where
 * it was), so a stray or future value from the renderer can never blank the UI —
 * it degrades to the last good language, and 'en' at worst.
 */
export function setMainLanguage(lng: unknown): void {
  if (typeof lng === 'string' && Object.prototype.hasOwnProperty.call(RESOURCES, lng)) {
    current = lng;
  }
}

/** The language main is currently answering in. */
export function currentMainLanguage(): string {
  return current;
}

/** Walk a dotted key ('common.cancel') into a resource tree; a string leaf or null. */
function lookup(tree: unknown, key: string): string | null {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') return null;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : null;
}

/** Substitute every `{{var}}` we have a value for; leave the rest untouched. */
function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
  );
}

/**
 * The raw fallback chain, with no interpolation: current language first, then
 * English, then — if English hasn't got it either — the key itself, so a mistyped
 * key surfaces visibly rather than as an empty string.
 *
 * Pure and parameterised over the resource map so the fallback can be tested
 * directly on a synthetic tree (a key present only in `en`), instead of only
 * through the shipped locales, where parity guarantees every real key exists in
 * every language and the English step can never actually fire.
 */
export function resolve(resources: Record<string, unknown>, lng: string, key: string): string {
  const hit = lookup(resources[lng], key) ?? lookup(resources[FALLBACK], key);
  return hit === null ? key : hit;
}

/**
 * Resolve a UI string in the current language.
 *
 * Missing keys fall back exactly like the renderer's i18next (see `resolve`).
 *
 * `{{godName}}` follows the renderer's convention: pass it in `vars` and it is
 * substituted like any other variable. (The renderer supplies it as an i18next
 * default variable; main has no such default, so a caller that wants the god's
 * live name passes it here.)
 */
export function mainT(key: string, vars?: Record<string, string | number>): string {
  return interpolate(resolve(RESOURCES, current, key), vars);
}
