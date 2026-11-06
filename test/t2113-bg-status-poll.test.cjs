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

// ------------------------------------------------------------------- tick() (pure, renderer)

test("KB5 (Kelly's review, the owner's bug): a STALE 'waiting' status with a now-idle screen IS re-checked and lifted", () => {
  // The exact mutant that survived: `if (!a.ptyId || a.status !== 'idle') continue;` --
  // skipping any agent not ALREADY idle would mean a 'waiting'/'blocked' agent, the one case
  // this whole card is about, never gets re-checked at all.
  const out = S.tick(
    [{ id: 'a', ptyId: 'p1', status: 'waiting', isGod: false }],
    () => '$ an ordinary settled shell prompt, nothing pending'
  );
  assert.deepEqual(out, [{ id: 'a', decision: { status: 'idle', clearBlockReason: true } }]);
});

test('KB5 CONTROL: the same mutant shape, applied directly -- proves the test above is not vacuous', () => {
  // Reproduces the surviving mutant's effect by hand: skip any agent whose status isn't
  // already 'idle'. Under that rule the stale 'waiting' agent above would NEVER be
  // reclassified, which is exactly the bug.
  const mutantTick = (agents, peek) => {
    const out = [];
    for (const a of agents) {
      if (!a.ptyId || a.status !== 'idle') continue;
      const decision = S.resyncBlockStatus(a.status, S.classifyPtyScreen(peek(a.ptyId), !!a.isGod));
      if (decision) out.push({ id: a.id, decision });
    }
    return out;
  };
  assert.deepEqual(mutantTick([{ id: 'a', ptyId: 'p1', status: 'waiting', isGod: false }], () => 'idle screen'), []);
});

test('a MISSED prompt (status idle/working, screen now shows a real prompt) IS set', () => {
  const out = S.tick(
    [{ id: 'a', ptyId: 'p1', status: 'idle', isGod: true }],
    () => 'Do you want to proceed?\n❯ 1. Yes'
  );
  assert.deepEqual(out, [{ id: 'a', decision: { status: 'blocked', clearBlockReason: false } }]);
});

test('an agent with no ptyId is skipped entirely (archived/never spawned)', () => {
  assert.deepEqual(S.tick([{ id: 'a', status: 'waiting', isGod: false }], () => 'anything'), []);
});

test('no change when status already agrees -- tick() returns nothing for it, same as resyncBlockStatus', () => {
  const out = S.tick(
    [
      { id: 'settled', ptyId: 'p1', status: 'idle', isGod: false },
      { id: 'stale', ptyId: 'p2', status: 'waiting', isGod: false }
    ],
    (ptyId) => (ptyId === 'p1' ? 'nothing going on' : 'nothing going on')
  );
  // Only 'stale' (p2) should be lifted; 'settled' (p1) already agrees and produces no entry.
  assert.deepEqual(out, [{ id: 'stale', decision: { status: 'idle', clearBlockReason: true } }]);
});

// ------------------------------------------- KB6 (Kelly's review): fleet.json wiring (source)

test('KB6: writeFleetSnapshot actually spreads deliveryPendingField into the per-agent record, not just defines it', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = idx.indexOf('function writeFleetSnapshot(');
  assert.ok(at >= 0, 'writeFleetSnapshot must still exist under this name');
  const fn = idx.slice(at, idx.indexOf('\n}\n', at));
  assert.match(
    fn,
    /\.\.\.deliveryPendingField\(workerWake\.unsubmittedSince\(id\)\),/,
    'the field the t-2113 fix added (deliveryPending:<ts>) must actually reach the fleet.json row this function builds -- dropping it survived every existing test because the pure function itself (tested above) is a different artifact from its wiring here'
  );
});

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
  // KB5b (Kelly's review, P3): the call site itself must actually hand tick() the real
  // agents list -- `tick(agents, ...)` -> `tick([], ...)` survived every existing test
  // because nothing pinned this one line; KB5's own tests drive tick() directly and never
  // notice the hook stopped feeding it anything.
  assert.match(block, /tick\(agents, \(ptyId\) => peekTerminalTail\(ptyId, 40\)\.join\('\\n'\)\)/);
});
