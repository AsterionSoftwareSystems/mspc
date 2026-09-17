'use strict';
// t-669: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532). GENERATED FROM the file against its a70fdff parent, never retyped.
//
// t-669 fix (1) gives RoutedMessagesFeed a scroll-anchor: a `scrollRef` + `prevMetricsRef` pair,
// a metrics snapshot inside refresh(), a useLayoutEffect that restores scrollTop after a poll lands
// new messages (plus angela's N1 follow-up: skip the assignment when scrollHeight didn't change,
// so an in-flight poll never snaps a reader back to a stale position), the
// `useLayoutEffect`/`nextFeedScrollTop` imports, and the scroll container's `ref={scrollRef}`.
// This is the NEWEST edit to this file as of this card, so the reconstructions run this undo FIRST
// (newest edit undone first, per t532/t517a's own established rule) — otherwise an older card's
// literal cannot match against text this card already changed.
const CCP_EDITS = [
 [
  "import { useEffect, useRef, useState, useCallback } from 'react';\n",
  "import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';\n"
 ],
 [
  "import { DeleteAgentModal } from './DeleteAgentModal';\nimport { RecoverAgentModal } from './RecoverAgentModal';\n",
  "import { DeleteAgentModal } from './DeleteAgentModal';\nimport { nextFeedScrollTop } from './feedScrollAnchor';\nimport { RecoverAgentModal } from './RecoverAgentModal';\n"
 ],
 [
  "  const limit = narrowed ? FEED_NARROW_LIMIT : 40;\n  const refresh = useCallback(async () => {\n    try { setMessages(await window.cth.hiveRoutedMessagesFeed(limit)); } catch { /* keep the last feed */ }\n  }, [limit]);\n  useEffect(() => {\n    refresh();\n    const timer = setInterval(whenVisible(refresh), 5000);\n    return () => clearInterval(timer);\n  }, [refresh]);\n  const shown = messages && filterRoutedFeed",
  "  const limit = narrowed ? FEED_NARROW_LIMIT : 40;\n  // t-669 fix (1): the feed sorts newest-first and inserts at the top, so a\n  // reader scrolled away from the top must not be shifted when new traffic\n  // lands — see feedScrollAnchor.ts. `scrollRef` is the actual scroll\n  // container below; `prevMetricsRef` snapshots its scrollTop/scrollHeight\n  // right before a refresh replaces `messages`, and the layout effect below\n  // restores the reader's position right after React re-renders the new rows.\n  const scrollRef = useRef<HTMLDivElement | null>(null);\n  const prevMetricsRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);\n  const refresh = useCallback(async () => {\n    const el = scrollRef.current;\n    prevMetricsRef.current = el ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight } : null;\n    try { setMessages(await window.cth.hiveRoutedMessagesFeed(limit)); } catch { /* keep the last feed */ }\n  }, [limit]);\n  useEffect(() => {\n    refresh();\n    const timer = setInterval(whenVisible(refresh), 5000);\n    return () => clearInterval(timer);\n  }, [refresh]);\n  useLayoutEffect(() => {\n    const el = scrollRef.current;\n    const prev = prevMetricsRef.current;\n    if (!el || !prev) return; // first mount, or the ref wasn't attached yet — nothing to anchor against\n    // t-669 N1 (angela): `prev` is snapshotted before the poll's await, so this effect fires on\n    // EVERY poll (setMessages always mints a new array). If the height didn't change, there is\n    // nothing to compensate for — assigning scrollTop here would snap a reader who scrolled WHILE\n    // the poll was in flight back to wherever they were when refresh() took the snapshot, which is\n    // the same class of jerk this fix exists to prevent, just narrower (only during the in-flight\n    // window). Leave scrollTop alone whenever the content didn't actually grow or shrink.\n    if (el.scrollHeight === prev.scrollHeight) return;\n    el.scrollTop = nextFeedScrollTop(prev.scrollTop, prev.scrollHeight, el.scrollHeight);\n  }, [messages]);\n  const shown = messages && filterRoutedFeed"
 ],
 [
  "      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--cth-paper-200)', padding: 10, display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--cth-font-mono)' }}>",
  "      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--cth-paper-200)', padding: 10, display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--cth-font-mono)' }}>"
 ],
];

function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    const hits = s.split(after).length - 1;
    if (hits > 1) throw new Error('t-669 text found more than once: ' + after.slice(0, 60));
    if (hits === 0) throw new Error('t-669 text not found: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
