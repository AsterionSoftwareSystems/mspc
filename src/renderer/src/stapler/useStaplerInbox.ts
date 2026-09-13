/**
 * t-589 — the app-window side of the Stapler: when main asks, queue the puck's
 * message for Michael in the composer's own queue (the same `enqueueMessage` his
 * composer uses), so it reaches him when he is idle, like anything typed to him.
 *
 * A window whose roster has no Michael (a floor without him) answers `noMichael`
 * and main tries the next window; any other answer ends the attempt, so a message
 * is never queued twice.
 */
import { useEffect } from 'react';
import { useStore } from '@/store/store';
import { pickMichael } from '@shared/stapler';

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
}
