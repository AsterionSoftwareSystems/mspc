/**
 * Scroll anchoring for RoutedMessagesFeed (t-669), CommandCenterPanel.tsx.
 *
 * THE BUG THIS FILE FIXES: the feed polls every 5s and hive.ts's
 * routedMessagesFeed() sorts newest-first, so a new routed message inserts a
 * row at the TOP of the list. React's stable `key={m.id}` means no remount,
 * but the DOM node for every row below the insertion still moves down by
 * that row's height. A reader scrolled away from the top has the pixels
 * under their eyes replaced by different content the instant ANY message
 * routes, with zero warning and zero animation.
 *
 * Kept free of DOM/React so the decision rule is unit-testable without a
 * live browser (this codebase carries no jsdom — see
 * test/t588h-trigger-history-tab.test.cjs's own note on why).
 */

/** Within this many px of 0 counts as "at the top" — a hair of slack for
 *  sub-pixel scroll positions some browsers report. */
export const AT_TOP_THRESHOLD_PX = 4;

export function wasAtTop(scrollTop: number, threshold = AT_TOP_THRESHOLD_PX): boolean {
  return scrollTop <= threshold;
}

/**
 * The scrollTop to apply right after new content lands.
 *
 * `prevScrollTop` / `prevScrollHeight` are the container's own metrics taken
 * just before the update; `nextScrollHeight` is the same container's height
 * just after. A reader already at the top is left alone — content arriving
 * above position 0 is the expected "something new happened" signal for
 * someone already watching the top. A reader scrolled away from the top
 * keeps the SAME content under their eyes: the height the update inserted
 * above the visible area is added straight into scrollTop, canceling out the
 * shift that would otherwise happen.
 */
export function nextFeedScrollTop(
  prevScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
  threshold = AT_TOP_THRESHOLD_PX
): number {
  if (wasAtTop(prevScrollTop, threshold)) return prevScrollTop;
  const delta = nextScrollHeight - prevScrollHeight;
  return Math.max(0, prevScrollTop + delta);
}
