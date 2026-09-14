/**
 * A refusal as data (t-590 S11).
 *
 * The shared validators — floor packages, hire manifests, integration records — run in main AND in the
 * renderer, and src/shared never imports i18next. So they do not write English: they hand back a stable
 * `code` and the values it names, and whoever SHOWS the refusal renders it with `codedText` — the
 * renderer with its `t`, main with `mainT` (src/main/i18n.ts). The words live in the four locales, one
 * namespace per module (FLOOR_ERRORS_NS, HIRE_ERRORS_NS, INTEGRATION_ERRORS_NS).
 */

/** A param is a plain value, or another coded piece (a floor error's "where") rendered in the same language. */
export type CodedParam = string | number | CodedError;
export interface CodedError { code: string; params?: Record<string, CodedParam> }
/** The translator shape both sides have: react-i18next's `t` and main's `mainT`. */
export type CodedT = (key: string, vars?: Record<string, string | number>) => string;

export function coded(code: string, params?: Record<string, CodedParam>): CodedError {
  return params ? { code, params } : { code };
}

export function isCoded(v: unknown): v is CodedError {
  return !!v && typeof v === 'object' && typeof (v as { code?: unknown }).code === 'string';
}

/** The refusal in the reader's language: `<ns>.<code>` with its params, a nested code rendered first. A plain
 *  string (an error that came from somewhere else — a dialog, the disk) passes through as it is. */
export function codedText(t: CodedT, ns: string, e: CodedError | string): string {
  if (typeof e === 'string') return e;
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(e.params ?? {})) vars[k] = typeof v === 'object' ? codedText(t, ns, v) : v;
  return t(`${ns}.${e.code}`, vars);
}
