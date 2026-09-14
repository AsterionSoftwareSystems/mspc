/**
 * t-494: the office-theme switch's teardown, out of OfficeThemePicker so it can
 * be exercised. It keeps the rule the component's comment always promised: if a
 * terminal will not close, the switch ABORTS. Nobody is archived and the new
 * theme is not written.
 *
 * window.cth.killPty never throws; it RESOLVES { ok: false, error }. The old
 * loop awaited it and moved on, so a PTY that refused to die was archived with
 * the rest and the theme was written anyway.
 */
import i18n from '@/i18n';
export interface SwitchVictim { id: string; name: string; ptyId?: string }

export interface SwitchDeps<T extends string> {
  killPty: (ptyId: string) => Promise<{ ok: boolean; error?: string }>;
  disposeTerminal: (ptyId: string) => void;
  archiveAgent: (id: string) => void;
  writeTheme: (id: T) => Promise<unknown>;
}

export type SwitchResult = { ok: true } | { ok: false; name: string; error: string };

/** main's PtyManager.kill answers `no pty: <id>` for a process that is already
 *  gone (src/main/pty.ts). Nothing is left to stop, so that is not a refusal. */
export function alreadyGone(error: string | undefined): boolean {
  return typeof error === 'string' && error.startsWith('no pty: ');
}

export async function switchOfficeTheme<T extends string>(
  id: T,
  victims: SwitchVictim[],
  deps: SwitchDeps<T>
): Promise<SwitchResult> {
  // Same order as before: stop every terminal, then archive, then persist.
  for (const a of victims) {
    if (!a.ptyId) continue;
    const r = await deps.killPty(a.ptyId);
    if (!r?.ok && !alreadyGone(r?.error)) {
      return { ok: false, name: a.name, error: r?.error || i18n.t('agentFlow.noAnswerTerminal') };
    }
    deps.disposeTerminal(a.ptyId);
  }
  for (const a of victims) deps.archiveAgent(a.id);
  await deps.writeTheme(id);
  return { ok: true };
}
