'use strict';

/**
 * t-2113 (owner report: delivery to background terminals arrives 40-50 min late; local
 * cases in hive/log.jsonl -- Ryan 2026-10-04, angela 2026-10-20 -- show the same
 * nudge -> deliver-unsubmitted(unverified) -> deliver(unverified, draftConsumed:false,
 * holdResolution:'released') cycle repeating with no path to 'submitted').
 *
 * Root cause: usePtyParser only classifies a screen into 'waiting'/'blocked' from bytes
 * that stream through a MOUNTED PtyTerminalView (PtyTerminalView.tsx wires `entry.onData`
 * on attach, clears it on detach). A backgrounded agent's status then freezes -- in
 * EITHER direction -- until the user happens to revisit its tab: a stale 'waiting'/
 * 'blocked' wedges canDeliverToAgent shut forever even after the real prompt is gone, and
 * a MISSED 'waiting'/'blocked' (a real approval prompt appears while backgrounded) lets
 * delivery through to type an Enter straight into it, which is exactly what the log
 * pattern above looks like from the outside.
 *
 * Fix: classifyPtyScreen/resyncBlockStatus (ptyScreenStatus.ts) are the SAME classification
 * usePtyParser already runs, pulled out so useHive.ts's new background poll can re-apply
 * them to a plain buffer-tail read (peekTerminalTail -- NOT gated on mount) on a timer,
 * independent of which tab is open.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const S = loadTs('src/renderer/src/hooks/ptyScreenStatus.ts');
const W = loadTs('src/main/workerWake.ts');

// --------------------------------------------------------------- classifyPtyScreen (pure)

test('empty / blank screen classifies idle', () => {
  assert.equal(S.classifyPtyScreen('', false), 'idle');
  assert.equal(S.classifyPtyScreen('   \n  ', false), 'idle');
});

test('a live turn ("esc to interrupt") classifies working, even over a stale block hint', () => {
  // A turn in progress always wins: the footer is current, the (y/n) text below it could be
  // scrollback from an ALREADY-answered prompt earlier in the same screen.
  assert.equal(S.classifyPtyScreen('(y/n)\n... esc to interrupt ...', false), 'working');
});

test('an approval prompt classifies waiting for a sub-agent, blocked for god', () => {
  assert.equal(S.classifyPtyScreen('Do you want to proceed?', false), 'waiting');
  assert.equal(S.classifyPtyScreen('Do you want to proceed?', true), 'blocked');
});

test('each BLOCK_HINTS pattern is recognized', () => {
  const samples = [
    'Do you want to proceed?',
    '❯ 1. Yes',
    "Yes, and don't ask again",
    'Overwrite the file (y/n)',
    'Continue? [y/n]'
  ];
  for (const s of samples) assert.equal(S.classifyPtyScreen(s, false), 'waiting', s);
});

test('the bare word "permission" alone (the footer every screen shows) does not classify blocked', () => {
  assert.equal(S.classifyPtyScreen('bypass permissions on (shift+tab to cycle)', false), 'idle');
});

test('only the last 400 chars are scanned for a block hint, same bound as usePtyParser', () => {
  const stale = 'Do you want to proceed?' + ' '.repeat(500) + 'ordinary output, nothing pending';
  assert.equal(S.classifyPtyScreen(stale, false), 'idle');
});

// --------------------------------------------------------------- resyncBlockStatus (pure)

test('no change when status already agrees with the screen', () => {
  assert.equal(S.resyncBlockStatus('waiting', 'waiting'), null);
  assert.equal(S.resyncBlockStatus('blocked', 'blocked'), null);
  assert.equal(S.resyncBlockStatus('idle', 'idle'), null);
  assert.equal(S.resyncBlockStatus('working', 'working'), null);
});

test('MISSED block: idle/working status but the screen shows a real prompt now -- correct it', () => {
  assert.deepEqual(S.resyncBlockStatus('idle', 'waiting'), { status: 'waiting', clearBlockReason: false });
  assert.deepEqual(S.resyncBlockStatus('working', 'blocked'), { status: 'blocked', clearBlockReason: false });
});

test('STALE block: status says waiting/blocked but the screen has settled idle -- lift it', () => {
  assert.deepEqual(S.resyncBlockStatus('waiting', 'idle'), { status: 'idle', clearBlockReason: true });
  assert.deepEqual(S.resyncBlockStatus('blocked', 'idle'), { status: 'idle', clearBlockReason: true });
});

test('STALE block but the screen reads working (a turn in progress) -- do NOT lift it yet', () => {
  // Not evidence the earlier prompt was answered: a model mid-turn, streaming prose with
  // no fresh tool line, also classifies 'working' (see usePtyParser) -- wait for a genuinely
  // settled ('idle') read instead of racing the live turn.
  assert.equal(S.resyncBlockStatus('waiting', 'working'), null);
  assert.equal(S.resyncBlockStatus('blocked', 'working'), null);
});

test('never touches a working<->idle transition on its own (the QUIESCE effect owns that)', () => {
  assert.equal(S.resyncBlockStatus('working', 'idle'), null);
  assert.equal(S.resyncBlockStatus('idle', 'working'), null);
});

test('switching between waiting and blocked (a respawn changes isGod) still corrects', () => {
  assert.deepEqual(S.resyncBlockStatus('waiting', 'blocked'), { status: 'blocked', clearBlockReason: false });
  assert.deepEqual(S.resyncBlockStatus('blocked', 'waiting'), { status: 'waiting', clearBlockReason: false });
});

// ------------------------------------------------------- deliveryPendingField (pure, main)

test('no hold (0) -- the field is omitted entirely, not sent as a zero/null', () => {
  assert.deepEqual(W.deliveryPendingField(0), {});
});

test('a hold since a real timestamp -- the field carries it verbatim', () => {
  assert.deepEqual(W.deliveryPendingField(1_800_000_000_000), { deliveryPending: 1_800_000_000_000 });
});

// --------------------------------------------- the background poll effect's own dep array

test('the background poll effect depends on tRef, not t itself (review fix) -- t in the deps would tear the interval down on every render that changes it', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  const i = src.indexOf("// 2f) t-2113: BACKGROUND 'waiting'/'blocked' re-check");
  assert.ok(i >= 0, 'the background poll effect must still exist, with its own anchor comment');
  const block = src.slice(i, src.indexOf('}, [config?.onboardingComplete]);', i) + '}, [config?.onboardingComplete]);'.length);
  assert.match(block, /tRef\.current\('blockedBanner\.waitingSummary'\)/, 'the banner text goes through the ref');
  assert.doesNotMatch(block, /\bt\('blockedBanner/, 'never the bare `t` inside this effect');
  assert.match(block, /\}, \[config\?\.onboardingComplete\]\);/, 'the dep array names only onboardingComplete -- never `t`');
});
