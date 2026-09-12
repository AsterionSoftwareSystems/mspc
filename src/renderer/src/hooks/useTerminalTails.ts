import { useEffect, useState } from 'react';
import { whenVisible } from '@/hooks/whenVisible';
import { peekTerminalTail } from '@/components/terminalPool';
import { TAIL_LINES } from '@/components/terminalTail';

/** t-532: how often the Pro monitor's card tails re-read their buffers. */
export const TAIL_POLL_MS = 1000;

const NO_TAILS: Record<string, string[]> = {};

/** t-532: the live tail of each pty, keyed by ptyId, refreshed by a poll that
 *  runs only while `enabled` (the caller passes "Pro monitor is on screen") and
 *  skips its ticks while the window is hidden (whenVisible, t-516 C2). Each tick
 *  reads the pooled xterm buffers in memory: no IPC, no new terminal. State only
 *  changes when some tail's text did, so a quiet floor re-renders nothing. */
export function useTerminalTails(ptyIds: readonly string[], enabled: boolean): Record<string, string[]> {
  const [tails, setTails] = useState<Record<string, string[]>>(NO_TAILS);
  const key = ptyIds.join('\n');
  useEffect(() => {
    if (!enabled) return;
    const ids = key ? key.split('\n') : [];
    const tick = () => setTails((prev) => {
      let changed = Object.keys(prev).length !== ids.length;
      const next: Record<string, string[]> = {};
      for (const id of ids) {
        const lines = peekTerminalTail(id, TAIL_LINES);
        next[id] = lines;
        if (!changed && (prev[id] === undefined || prev[id].join('\n') !== lines.join('\n'))) changed = true;
      }
      return changed ? next : prev;
    });
    tick();
    const timer = setInterval(whenVisible(tick), TAIL_POLL_MS);
    return () => clearInterval(timer);
  }, [key, enabled]);
  return enabled ? tails : NO_TAILS;
}
