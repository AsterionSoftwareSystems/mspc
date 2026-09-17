'use strict';

/*
 * t-669 fix (1): the Command Center's EVERYONE/agent/search message feed
 * (RoutedMessagesFeed, CommandCenterPanel.tsx) polls every 5s and inserts new
 * routed messages at the TOP of the list. Before this fix there was no
 * scroll-anchoring logic at all — a reader scrolled away from the top had
 * their view shifted by whatever height the new row(s) added, every single
 * poll that saw new traffic. This pins the decision rule
 * (feedScrollAnchor.ts) that replaces "do nothing" with "keep the same
 * content under the reader unless they're already watching the top."
 *
 * Run: node --test test/t669-feed-scroll-anchor.test.cjs
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { wasAtTop, nextFeedScrollTop, AT_TOP_THRESHOLD_PX } = loadTs('src/renderer/src/components/feedScrollAnchor.ts');

test('wasAtTop: scrollTop 0 is at the top', () => {
  assert.equal(wasAtTop(0), true);
});
test('wasAtTop: a hair of slack (within the threshold) still counts as at the top', () => {
  assert.equal(wasAtTop(AT_TOP_THRESHOLD_PX), true);
  assert.equal(wasAtTop(AT_TOP_THRESHOLD_PX - 1), true);
});
test('wasAtTop: past the threshold is not at the top', () => {
  assert.equal(wasAtTop(AT_TOP_THRESHOLD_PX + 1), false);
  assert.equal(wasAtTop(500), false);
});

test('at the top: new content is allowed to arrive normally (scrollTop unchanged, stays 0)', () => {
  // 3 new messages landed, each ~80px tall -> scrollHeight grew by 240.
  const result = nextFeedScrollTop(/* prevScrollTop */ 0, /* prevScrollHeight */ 2000, /* nextScrollHeight */ 2240);
  assert.equal(result, 0, 'a reader already at the top should just see the new content appear above');
});

test('THE BUG, demonstrated: a reader scrolled away from the top, left uncompensated (todays behavior), ends up looking at different content', () => {
  const prevScrollTop = 500;
  const prevScrollHeight = 2000;
  const nextScrollHeight = 2100; // one new ~100px row inserted above everything
  // "Today" = no anchoring at all: scrollTop is simply whatever it already
  // was, in raw pixels, while 100px of new content landed above it.
  const todaysUncompensatedScrollTop = prevScrollTop;
  const fixed = nextFeedScrollTop(prevScrollTop, prevScrollHeight, nextScrollHeight);
  assert.notEqual(fixed, todaysUncompensatedScrollTop, 'the fix must move scrollTop to counter the insert — leaving it unchanged is the bug');
  assert.equal(fixed, prevScrollTop + (nextScrollHeight - prevScrollHeight), 'compensation must exactly cancel the inserted height, keeping the same content under the reader');
});

test('scrolled away from the top: scrollTop absorbs exactly the inserted height', () => {
  assert.equal(nextFeedScrollTop(500, 2000, 2100), 600);
  assert.equal(nextFeedScrollTop(1200, 5000, 5000), 1200, 'no new content, no shift');
});

test('never returns a negative scrollTop even if content shrank below the previous position', () => {
  // Pathological (messages pruned from under a scrolled-away reader) but must not go negative.
  assert.equal(nextFeedScrollTop(100, 2000, 1000), 0);
});
