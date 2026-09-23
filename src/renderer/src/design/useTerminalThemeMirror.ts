/**
 * t-773 phase 2 (pilot) — the React half of the `terminalTheme` mirror.
 *
 * Two components write the same config key (`App.tsx`'s title-bar toggle and
 * `FullscreenTerminal.tsx`'s focus-mode toggle), so the outcome handling lives here
 * once. The decision itself is in `terminalThemeMirror.ts`, which has no React in it and
 * is tested on its own; this file is only state plus wording.
 */
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  bridgeDeps, mirrorNoticeKey, mirrorTerminalTheme, type MirrorOutcome
} from './terminalThemeMirror';
import { createMirrorSequence } from './mirrorSequence';
import type { AppTheme } from './theme';

export interface TerminalThemeMirror {
  /** What to tell the user, or `undefined` while the mirror is fine. */
  notice: string | undefined;
  /** Mirror `next` into the config. Never rejects; the outcome becomes `notice`. */
  mirror: (next: AppTheme) => void;
}

export function useTerminalThemeMirror(): TerminalThemeMirror {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<MirrorOutcome | undefined>(undefined);

  // N2: two quick toggles race, and the last to RESOLVE is not the last REQUESTED. The
  // ticket makes a superseded answer lose instead of overwriting the current one.
  const sequence = useRef(createMirrorSequence());

  const mirror = useCallback((next: AppTheme) => {
    const ticket = sequence.current.issue();
    void mirrorTerminalTheme(next, bridgeDeps()).then((settled) => {
      if (sequence.current.accepts(ticket)) setOutcome(settled);
    });
  }, []);

  const key = outcome && mirrorNoticeKey(outcome);
  const notice = key && outcome && outcome.state !== 'mirrored'
    ? t(key, { cause: outcome.cause })
    : undefined;

  return { notice, mirror };
}
