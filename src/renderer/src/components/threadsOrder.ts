/**
 * Thread grouping + ordering for ThreadsPanel.tsx (t-669).
 *
 * Split out of the component so both are unit-testable without a DOM (this
 * codebase does not carry jsdom — see test/t588h-trigger-history-tab.test.cjs's
 * own note on why — so any logic worth pinning needs to live in a plain .ts
 * file a plain node test can `require` via load-ts.cjs).
 *
 * THE BUG THIS FILE FIXES: groupThreads() alone re-sorts every conversation by
 * "most recent activity" on every poll (ThreadsPanel.tsx polls every 3s).
 * Read that alone and a conversation the human is NOT currently reading jumps
 * above the one they ARE reading the moment it gets a new message — the
 * conversation being read visibly moves under the reader with zero warning.
 * stableThreadOrder() is the fix: once a conversation has been rendered, its
 * position never changes again for as long as it keeps existing in the feed.
 * A conversation that has never been seen before is genuinely new, so it
 * surfaces (at the top, most-recent-first among the new ones) — but nothing
 * already on screen ever reorders relative to anything else already on
 * screen. See test/t669-threads-order.test.cjs for the naive-resort-vs-fixed
 * comparison.
 */

// Derive the message shape from the preload-exposed API so the renderer never
// reaches across project boundaries for a type (window.cth is globally typed).
export type HiveMessage = Awaited<ReturnType<Window['cth']['hiveInbox']>>[number];

export interface Thread {
  conversation: string;
  subject: string;
  messages: HiveMessage[];
}

/** Group messages by conversation, each thread's own messages oldest-first,
 *  threads themselves sorted by most-recent-activity — UNSTABLE on its own
 *  (see the module doc): call stableThreadOrder() on the result before
 *  rendering, don't render this directly across polls. */
export function groupThreads(msgs: HiveMessage[], noSubject: string): Thread[] {
  const by = new Map<string, HiveMessage[]>();
  for (const m of msgs) {
    const arr = by.get(m.conversation) ?? [];
    arr.push(m);
    by.set(m.conversation, arr);
  }
  return [...by.entries()]
    .map(([conversation, list]) => {
      const sorted = [...list].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      return { conversation, subject: sorted[0]?.subject || noSubject, messages: sorted };
    })
    .sort((a, b) => {
      const la = a.messages[a.messages.length - 1].created_at;
      const lb = b.messages[b.messages.length - 1].created_at;
      return la < lb ? 1 : -1; // newest activity first
    });
}

/** The conversation ids in a rendered list, in their rendered order — what a
 *  caller feeds back in as `previousOrder` on the next poll. */
export function orderOf(threads: Thread[]): string[] {
  return threads.map((t) => t.conversation);
}

/**
 * Freeze the relative order of conversations already seen; only a
 * conversation that was NOT in `previousOrder` is free to take a new
 * position (it has none to preserve). `freshThreads` should already be
 * groupThreads()'s own "most recent activity first" order — that order is
 * used ONLY to place brand-new conversations relative to each other and to
 * each other's recency, never to move a conversation that was already
 * rendered last time.
 */
export function stableThreadOrder(freshThreads: Thread[], previousOrder: string[]): Thread[] {
  if (previousOrder.length === 0) return freshThreads;
  const byConv = new Map(freshThreads.map((t) => [t.conversation, t] as const));
  const knownIds = new Set(previousOrder);
  const stillKnown = previousOrder
    .filter((id) => byConv.has(id))
    .map((id) => byConv.get(id)!);
  const brandNew = freshThreads.filter((t) => !knownIds.has(t.conversation));
  return [...brandNew, ...stillKnown];
}
