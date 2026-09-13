/**
 * i18n bootstrap — react-i18next with inline JSON resources.
 *
 * English is the fallback for any missing key, in every language.
 * The user's choice is persisted in localStorage (`cth.language`) and always
 * wins.
 *
 * With nothing saved the app starts in Spanish on a Spanish-language machine,
 * and in English everywhere else. That is NARROWER than auto-detect, and the
 * difference is the whole point: this file used to refuse to read the OS locale
 * at all, because turning an existing user's UI into a PARTIAL translation they
 * never asked for is a regression. Spanish is the one locale the fork's owner
 * asked to have followed, so it is the one code that gets to arrive on its own;
 * a Chinese or Arabic machine still starts in English exactly as before, and
 * anyone who has already picked a language is untouched.
 *
 * The one behaviour this does change: a Spanish-OS user who never picked a
 * language and was happy in English now opens in Spanish. That is the intended
 * trade, not an oversight.
 *
 * Adding a language: drop a `locales/<code>.json` with the exact same key
 * tree as `en.json`, register it in `resources` and `supportedLngs`, and add
 * an entry to `LANGUAGES` (Settings → General exposes the picker from that
 * list). Give it `dir: 'rtl'` if it is a right-to-left script. No other code
 * needs to change.
 *
 * `test/locale-parity.test.cjs` enforces that key tree by FULL PATH — a locale
 * with the right number of keys and the wrong ones still fails — and also
 * rejects empty strings and dropped {{interpolations}}. It must stay green
 * always, mid-translation included (a new locale starts as a copy of `en.json`);
 * a red there is a real fault, not progress.
 *
 * Writing or editing Spanish: `docs/ES-AR-VOICE.md`. It carries the decisions
 * already made (voseo, typography preserved rather than translated, the glossary,
 * what is never translated) so the fifth person to touch a string does not have
 * to guess what the first four were doing.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_GOD_NAME } from '@shared/godIdentity';
import en from './locales/en.json';
import zhCN from './locales/zh-CN.json';
import ar from './locales/ar.json';
import esAR from './locales/es-AR.json';

/**
 * The languages the Settings picker offers, in display order.
 *
 * `dir` is the language's WRITING DIRECTION, and it is the ONLY thing the app
 * keys right-to-left layout off. Not the OS locale, not the content of a
 * document, not a system font — the language the user picked here, and nothing
 * else. That is what makes RTL inert for everybody who has not picked an RTL
 * language: `dir` is 'ltr' for every one of them, so every `isRtl` branch in
 * the renderer takes the same path it took before Arabic existed.
 */
export const LANGUAGES = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'zh-CN', label: '简体中文', dir: 'ltr' },
  { code: 'ar', label: 'العربية', dir: 'rtl' },
  { code: 'es-AR', label: 'Español', dir: 'ltr' }
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];

/** Language codes that read right-to-left, derived from LANGUAGES itself so a
 *  new locale cannot be registered with a direction and then forgotten here. */
const RTL_CODES: ReadonlySet<string> = new Set(
  LANGUAGES.filter((l) => l.dir === 'rtl').map((l) => l.code)
);

/**
 * Does this language code read right-to-left?
 *
 * Deliberately EXACT-MATCH on a registered code rather than a prefix or a
 * script guess. An unknown code is left-to-right, which is the direction every
 * user had before this shipped — an unrecognised value must never be able to
 * mirror somebody's UI.
 */
export function isRtlLanguage(lng: string | undefined | null): boolean {
  return !!lng && RTL_CODES.has(lng);
}

/** `'rtl'` or `'ltr'` for a language code, for a `dir` attribute. */
export function directionFor(lng: string | undefined | null): 'rtl' | 'ltr' {
  return isRtlLanguage(lng) ? 'rtl' : 'ltr';
}

const STORAGE_KEY = 'cth.language';

const SUPPORTED: readonly string[] = LANGUAGES.map((l) => l.code);

/**
 * The orchestrator's display name, for every string that talks about it.
 *
 * The user can rename the god, and roughly forty strings mention it. Baking
 * "Michael" into the locale files would silently undo that rename everywhere at
 * once — a bug this codebase has already fixed three times in the spawn path.
 * So the locales say `{{godName}}` and the live name is supplied here as an
 * i18next DEFAULT VARIABLE, which means no call site has to pass it. A call site
 * that needs a variant (an upper-cased title, say) still overrides it by passing
 * `godName` explicitly.
 */
export function setGodName(name: string | undefined | null): void {
  const next = name?.trim() || DEFAULT_GOD_NAME;
  const interpolation = i18n.options.interpolation ?? (i18n.options.interpolation = {});
  const vars = interpolation.defaultVariables ?? (interpolation.defaultVariables = {});
  if (vars.godName === next) return;
  vars.godName = next;
  // react-i18next re-renders on this event. Without it a rename would only
  // reach strings that happened to re-render for some other reason.
  i18n.emit('languageChanged', i18n.language);
}

/**
 * The saved choice; failing that, Spanish on a Spanish-language machine; failing
 * that, English.
 *
 * A saved choice ALWAYS wins, including a saved 'en' on a Spanish machine — the
 * OS is a default, never an override.
 *
 * The match is on the language SUBTAG only (`es`, `es-ES`, `es-419`, `es-AR`…):
 * this fork ships one Spanish, so every Spanish-speaking machine gets it rather
 * than only the handful tagged es-AR. No other language is auto-detected.
 */
function detectLanguage(): string {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && SUPPORTED.includes(saved as LanguageCode)) return saved;
  } catch { /* localStorage unavailable — fall through to the OS */ }
  try {
    const osLang = typeof navigator !== 'undefined' ? navigator.language : '';
    if (/^es\b/i.test(osLang ?? '')) return 'es-AR';
  } catch { /* no navigator (tests/SSR) — English it is */ }
  return 'en';
}

/**
 * Report the UI language to the MAIN process.
 *
 * Main has no i18n of its own and the choice lives here in localStorage, not in
 * config, so the only way main can localise a dialog/menu/notification is if we
 * tell it. Fire-and-forget and fully guarded: a window without the bridge (tests,
 * SSR) or an old preload just leaves main on English, which is the fallback
 * anyway — reporting the language must never be able to break switching it.
 */
function reportLanguageToMain(lng: string): void {
  try { window.cth?.setUiLanguage?.(lng); } catch { /* no bridge (tests/SSR) — main stays on 'en' */ }
}

/** Switch language now and persist the choice for next launch. */
export function setLanguage(lng: string): void {
  void i18n.changeLanguage(lng);
  try { window.localStorage.setItem(STORAGE_KEY, lng); } catch { /* best-effort */ }
  reportLanguageToMain(lng);
}

const detected = detectLanguage();

void i18n
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      'zh-CN': { translation: zhCN },
      ar: { translation: ar },
      'es-AR': { translation: esAR }
    },
    lng: detected,
    fallbackLng: 'en',
    supportedLngs: ['en', 'zh-CN', 'ar', 'es-AR'],
    // Resources are bundled inline, so nothing ever suspends — the string is
    // there at init time. Keeping this false lets every component call
    // useTranslation() without wrapping the tree in <Suspense>.
    react: { useSuspense: false },
    // `defaultVariables` is what lets every {{godName}} string resolve without
    // its call site knowing god's name. setGodName() keeps it current.
    interpolation: { escapeValue: false, defaultVariables: { godName: DEFAULT_GOD_NAME } },
    returnNull: false
  });

// Tell main what we booted in — once, right after init — so a native dialog or
// notification fired before the user ever opens the language picker is already
// in the right language.
reportLanguageToMain(detected);

export default i18n;
