import type { TFunction } from 'i18next';

/**
 * t-590 S14 (Kelly's review of S12): a Claude account's DEFAULT label, in the UI language.
 *
 * Main words a new account's default label once, when it is added (`mainUi.accountN`
 * in the language active at that moment, src/main/claudeProfiles.ts), and the config
 * keeps that text — so it froze in that language. The id `cuenta-N` is config data and
 * carries the number; a label that is any locale's default wording for that number
 * (`variants(n)`; the pre-S12 'Cuenta N' is es-AR's own) is shown in the current
 * language. A label the user typed is shown exactly as written.
 */
const ACCOUNT_ID = /^cuenta-(\d+)$/;

export function accountLabel(
  p: { id: string; label: string },
  t: TFunction,
  variants: (n: number) => readonly string[]
): string {
  const m = ACCOUNT_ID.exec(p.id);
  if (!m) return p.label;
  const n = Number(m[1]);
  const label = p.label.trim();
  return !label || variants(n).includes(label) ? t('mainUi.accountN', { n }) : p.label;
}
