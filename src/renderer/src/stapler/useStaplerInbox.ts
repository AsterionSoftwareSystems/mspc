/**
 * t-589 — the app-window side of the Stapler:
 *
 *   - when main asks, queue the puck's message for Michael in the composer's own
 *     queue (the same `enqueueMessage` his composer uses), so it reaches him when he
 *     is idle, like anything typed to him. A window whose roster has no Michael (a
 *     floor without him) answers `noMichael` and main tries the next window; any other
 *     answer ends the attempt, so a message is never queued twice.
 *   - (t-589 B) hand main the puck's words, resolved by THIS window's i18n — the
 *     user's language and the orchestrator's live name — on start and whenever the
 *     language (or the name, which re-emits the same event) changes. The puck has no
 *     i18n of its own; main passes these on.
 */
import { useEffect } from 'react';
import i18n from '@/i18n';
import { useStore } from '@/store/store';
import { flatCopyKeys, pickMichael } from '@shared/stapler';

export function useStaplerInbox(): void {
  useEffect(() => window.cth.onStaplerDeliver(({ nonce, body }) => {
    const st = useStore.getState();
    const michael = pickMichael(st.agents);
    if (!michael) {
      window.cth.staplerDelivered({ nonce, ok: false, noMichael: true, error: 'Michael is not on this floor' });
      return;
    }
    if (typeof body !== 'string' || !body.trim()) {
      window.cth.staplerDelivered({ nonce, ok: false, error: 'empty message' });
      return;
    }
    st.enqueueMessage(michael.id, body);
    window.cth.staplerDelivered({ nonce, ok: true });
  }), []);

  useEffect(() => {
    const sendCopy = (): void => {
      const en = (i18n.getResourceBundle('en', 'translation') as { stapler?: Record<string, unknown> } | undefined)?.stapler ?? {};
      const copy: Record<string, string> = {};
      for (const key of flatCopyKeys(en)) copy[key] = i18n.t(`stapler.${key}`);
      window.cth.staplerSetCopy(copy);
    };
    sendCopy();
    i18n.on('languageChanged', sendCopy);
    return () => { i18n.off('languageChanged', sendCopy); };
  }, []);
}
