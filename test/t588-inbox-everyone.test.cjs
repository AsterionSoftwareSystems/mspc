'use strict';

/**
 * t-588 stage 2a — the Inbox screen's second tab, EVERYONE ("All routed
 * messages"): a real, merged, read-only feed of every hive message, reusing
 * main's EXISTING `window.cth.hiveMessages` reader (hive.ts's `voiceMessages`,
 * already deduped/sorted/redacted for the voice-briefing feature — see
 * test/voice-messages.test.cjs for that reader's own coverage; not retested
 * here).
 *
 * NOT PROVEN here: the live async mount → fetch → re-render cycle inside a
 * real React tree (this repo's hook-harness mount() loop is synchronous and
 * doesn't flush a promise microtask, so simulating that faithfully would need
 * a bespoke stateful harness with real cost and little extra confidence given
 * the pieces below). Covered instead, each for real: the pure per-message
 * transforms (`filesMentionedIn`, the act→colour/label maps) executed via the
 * same ts.transpileModule + Function-loader slice technique this repo already
 * uses for a pure function embedded in a .tsx file (t579's AppOverlaySlot),
 * and the wiring's exact shape via source-text assertions against the real
 * file (the call site, the tab entry, the gates).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const CC = path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx');
const src = fs.readFileSync(CC, 'utf8');

const MESSAGE_ACTS = ['request', 'inform', 'propose', 'query', 'agree', 'refuse', 'done'];

// ── extract & execute the pure pieces for real (no JSX in any of them) ───────

function sliceBetween(startMark, endMark) {
  const a = src.indexOf(startMark);
  assert.ok(a !== -1, `missing ${startMark}`);
  const b = src.indexOf(endMark, a);
  assert.ok(b > a, `missing ${endMark} after ${startMark}`);
  return src.slice(a, b);
}

function loadModule(tsSource) {
  const out = ts.transpileModule(tsSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', out.outputText)(mod, mod.exports);
  return mod.exports;
}

const actMapsSrc = sliceBetween(
  "const ACT_COLOR: Record<RoutedMsg['act'], string> = {",
  '/** A message card\'s body is clamped'
);
const ACT_MAPS = loadModule(
  `type RoutedMsg = { act: string };\n` +
  `export const ACT_COLOR: Record<string, string> = {${actMapsSrc.slice(actMapsSrc.indexOf('{') + 1, actMapsSrc.lastIndexOf('};'))}};\n` +
  actMapsSrc.slice(actMapsSrc.indexOf('const ACT_LABEL_KEY'))
    .replace('const ACT_LABEL_KEY', 'export const ACT_LABEL_KEY')
);

const filesFnSrc = sliceBetween('function filesMentionedIn(body: string): string[] {', 'function RoutedMessagesFeed()');
const FILES = loadModule('export ' + filesFnSrc.slice(0, filesFnSrc.lastIndexOf('}\n') + 1));

test('ACT_COLOR and ACT_LABEL_KEY cover exactly the 7 MessageAct values (control: a missing/extra act → red)', () => {
  assert.deepEqual(Object.keys(ACT_MAPS.ACT_COLOR).sort(), [...MESSAGE_ACTS].sort());
  assert.deepEqual(Object.keys(ACT_MAPS.ACT_LABEL_KEY).sort(), [...MESSAGE_ACTS].sort());
});

test('every act label key is its own distinct inboxScreen.act* i18n key (no two acts sharing one label)', () => {
  const keys = Object.values(ACT_MAPS.ACT_LABEL_KEY);
  assert.equal(new Set(keys).size, keys.length, 'no duplicate label keys');
  for (const k of keys) assert.match(k, /^inboxScreen\.act[A-Z]/);
});

test('filesMentionedIn: catches a backtick-quoted, extension-bearing token, ignores everything else, dedups', () => {
  assert.deepEqual(FILES.filesMentionedIn('see `index.html` and also `research/x.md`'), ['index.html', 'research/x.md']);
  assert.deepEqual(FILES.filesMentionedIn('no backticks here at all'), [], 'plain prose: nothing caught');
  assert.deepEqual(FILES.filesMentionedIn('`nodotext` is not a file'), [], 'no extension: not caught (control)');
  assert.deepEqual(FILES.filesMentionedIn('mentioned twice: `a.ts` ... again `a.ts`'), ['a.ts'], 'deduped, order preserved');
});

// ── the wiring's exact shape, verified against the real source ──────────────

test('the Inbox tab bar gained EVERYONE as its second entry, labelled inboxScreen.everyone', () => {
  assert.match(src, /const INBOX_TABS: ReadonlyArray<\{ key: InboxSubTab; labelKey: string \}> = \[\s*\{ key: 'ask-me', labelKey: 'commandCenter\.tabs\.human' \},\s*\{ key: 'everyone', labelKey: 'inboxScreen\.everyone' \}\s*\];/);
  assert.match(src, /type InboxSubTab = 'ask-me' \| 'everyone';/);
  assert.match(src, /\{sub === 'everyone' && <RoutedMessagesFeed \/>\}/);
});

test('RoutedMessagesFeed fetches through the EXISTING window.cth.hiveMessages reader, capped at its own hard limit', () => {
  assert.match(src, /setMessages\(await window\.cth\.hiveMessages\(\{ limit: 40 \}\)\)/);
});

test('the needs-reply chip is gated on the real requires_reply flag, never shown unconditionally', () => {
  const feed = sliceBetween('function RoutedMessagesFeed()', '\n}\n\n/** t-520 stage 4');
  assert.match(feed, /\{m\.requires_reply && \(/);
});

test('the body clamp reads FEED_CLAMP_LINES, not a magic number re-typed at the call site', () => {
  assert.match(src, /const FEED_CLAMP_LINES = 4;/);
  assert.match(src, /lines\.length > FEED_CLAMP_LINES/);
  assert.match(src, /lines\.slice\(0, FEED_CLAMP_LINES\)/);
});

test('the empty state shows only once the feed has loaded and is genuinely empty (never during the initial null/loading state)', () => {
  assert.match(src, /\{messages && messages\.length === 0 && \(/, 'gated on messages !== null, not just falsy');
});

// ── i18n: every key this feed uses actually exists (all 4 locales) ──────────

const KEYS_USED = [
  'inboxScreen.everyone', 'inboxScreen.needsReply', 'inboxScreen.showMoreLine',
  'inboxScreen.showMoreLines', 'inboxScreen.empty',
  ...Object.values(ACT_MAPS.ACT_LABEL_KEY)
];
for (const code of ['en', 'es-AR', 'zh-CN', 'ar']) {
  test(`${code}.json carries every inboxScreen key RoutedMessagesFeed actually calls t() with`, () => {
    const locale = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8'));
    for (const key of KEYS_USED) {
      const value = key.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), locale);
      assert.equal(typeof value, 'string', `${code}: missing ${key}`);
    }
  });
}

// ── NEGATIVE CONTROLS ─────────────────────────────────────────────────────────

test('CONTROL: an act missing from ACT_COLOR would leave the completeness check red (proves it is not vacuous)', () => {
  const tampered = { ...ACT_MAPS.ACT_COLOR };
  delete tampered.refuse;
  assert.notDeepEqual(Object.keys(tampered).sort(), [...MESSAGE_ACTS].sort());
});

test('CONTROL: filesMentionedIn without the extension group would also catch bare backticked words', () => {
  const noExt = (body) => {
    const out = [];
    const re = /`([\w./-]+)`/g;
    let m;
    while ((m = re.exec(body))) if (!out.includes(m[1])) out.push(m[1]);
    return out;
  };
  assert.deepEqual(noExt('`nodotext` is not a file'), ['nodotext'], 'the naive version WOULD catch it — proves the real regex\'s extension requirement is load-bearing');
  assert.deepEqual(FILES.filesMentionedIn('`nodotext` is not a file'), []);
});
