'use strict';

/**
 * t-503: two dispatch requests that were lost now reach the god.
 *
 *   (a) SetupPanel's "ask Michael" seeded the dispatch box and asked for the
 *       'floor' tab, but never selected the god: with anyone else on screen the
 *       request went to an agent that has no dispatch box, in Chill and in Pro.
 *   (b) TaskDetailOverlay's "assign" selected the god but never focused him: in
 *       Pro, with another agent in focus, the seeded text sat in a panel nobody
 *       could see.
 *
 * Both now call the store's openGodTab (Kevin, t-493 stage B), which selects the
 * god, focuses him, and requests the tab LAST, because select() clears the tab
 * request. The seed is untouched by either call, so it keeps its place.
 *
 * Each path is pinned twice: at the call site (source), and by replaying its
 * store calls against the REAL store from the states where it used to fail.
 * Each carries a negative control: the old sequence, replayed from the same
 * state, really does lose the dispatch.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const { useStore } = loadTs('src/renderer/src/store/store.ts');

const GOD = { id: 'god-1', isGod: true, name: 'Michael', character: 'michael', accent: 'lemon', status: 'idle', ptyId: 'pty-god' };
const OTHER = { id: 'stanley-1', isGod: false, name: 'Stanley', character: 'stanley', accent: 'sky', status: 'idle', ptyId: 'pty-stanley' };

/** The two states the bug lived in: another agent selected (Chill), or another
 *  agent selected AND focused (Pro). */
function onScreen(mode) {
  useStore.setState({
    agents: [OTHER, GOD],
    selectedId: OTHER.id,
    fullscreenAgentId: mode === 'pro' ? OTHER.id : null,
    ccTabRequest: null,
    dispatchSeedRequest: null
  });
}

/** Where a dispatch has to end up: the god selected and focused, his monitor
 *  tab requested, and the seeded text still there. */
function assertReachesGod(text, label) {
  const s = useStore.getState();
  assert.equal(s.selectedId, GOD.id, `${label}: the god must be selected`);
  assert.equal(s.fullscreenAgentId, GOD.id, `${label}: the god must be the one on screen`);
  assert.equal(s.ccTabRequest?.tab, 'floor', `${label}: his monitor tab (the dispatch box) must be requested`);
  assert.equal(s.dispatchSeedRequest?.text, text, `${label}: the seeded text must survive`);
}

/** The body of one arrow-function handler, from its declaration to the next
 *  handler-closing line. */
function body(src, decl) {
  const i = src.indexOf(decl);
  assert.ok(i >= 0, `${decl} not found`);
  return src.slice(i, src.indexOf('\n  };\n', i));
}

// ── (a) SetupPanel: ask Michael ──────────────────────────────────────────────

test('(a) SetupPanel askMichael seeds the dispatch box, then routes through openGodTab', () => {
  const src = read('src/renderer/src/components/SetupPanel.tsx');
  const fn = body(src, 'const askMichael = () => {');
  assert.match(fn, /requestDispatchSeed\(setupPrompt\(missingEssential\)\);\s*openGodTab\('floor'\);/);
  assert.doesNotMatch(fn, /requestCommandCenterTab\(/, 'no bare tab request: it would go to whoever is on screen');
  assert.match(src, /const openGodTab = useStore\(\(s\) => s\.openGodTab\);/);
});

test('(a) askMichael reaches the god from Chill and from Pro', () => {
  for (const mode of ['chill', 'pro']) {
    onScreen(mode);
    const st = useStore.getState();
    st.requestDispatchSeed('install the missing tools');
    st.openGodTab('floor');
    assertReachesGod('install the missing tools', `askMichael from ${mode}`);
  }
});

test('(a) NEGATIVE CONTROL: the old askMichael (seed + tab, no select) loses the dispatch', () => {
  for (const mode of ['chill', 'pro']) {
    onScreen(mode);
    const st = useStore.getState();
    st.requestDispatchSeed('install the missing tools');
    st.requestCommandCenterTab('floor');
    assert.throws(() => assertReachesGod('install the missing tools', `old askMichael from ${mode}`), /the god must be selected/);
  }
});

// ── (b) TaskDetailOverlay: assign ────────────────────────────────────────────

test('(b) TaskDetailOverlay assign seeds the dispatch box, then routes through openGodTab', () => {
  const fn = body(read('src/renderer/src/components/TaskDetailOverlay.tsx'), 'const assign = () => {');
  assert.match(fn, /st\.requestDispatchSeed\(`Task: \$\{task\.title\}\\nContext: \$\{desc\}\\n`\);[\s\S]*?st\.openGodTab\('floor'\);/);
  assert.doesNotMatch(fn, /st\.select\(|st\.requestCommandCenterTab\(/, 'the order belongs to openGodTab, not to this call site');
  assert.match(fn, /closeTaskDetail\(\);/, 'and the overlay still closes');
});

test('(b) assign reaches the god in Pro with another agent in focus, and from Chill', () => {
  for (const mode of ['pro', 'chill']) {
    onScreen(mode);
    const st = useStore.getState();
    st.requestDispatchSeed('Task: ship it\nContext: (no description)\n');
    st.openGodTab('floor');
    assertReachesGod('Task: ship it\nContext: (no description)\n', `assign from ${mode}`);
  }
});

test('(b) NEGATIVE CONTROL: the old assign (select, seed, tab, no focus) loses the dispatch in Pro', () => {
  onScreen('pro');
  const st = useStore.getState();
  st.select(GOD.id);
  st.requestDispatchSeed('Task: ship it\nContext: (no description)\n');
  st.requestCommandCenterTab('floor');
  assert.throws(() => assertReachesGod('Task: ship it\nContext: (no description)\n', 'old assign from pro'), /the god must be the one on screen/);
});
