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
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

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

const filesFnSrc = sliceBetween('function filesMentionedIn(body: string): string[] {', "function RoutedMessageCard(");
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

// ── RoutedMessageCard: extracted as a pure component (Kelly's testing note) —
// loaded and RENDERED for real via react-dom/server, not source-text regex. ──

const cardSrc = sliceBetween('function RoutedMessageCard(', 'function RoutedMessagesFeed()');
const CARD = (() => {
  const out = ts.transpileModule(
    `import { useTranslation } from 'react-i18next';\n` +
    `const ACT_COLOR = ${JSON.stringify(ACT_MAPS.ACT_COLOR)};\n` +
    `const ACT_LABEL_KEY = ${JSON.stringify(ACT_MAPS.ACT_LABEL_KEY)};\n` +
    `const FEED_CLAMP_LINES = 4;\n` +
    `${FILES.filesMentionedIn.toString()}\n` +
    `export ${cardSrc.slice(0, cardSrc.lastIndexOf('}\n') + 1)}`,
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  );
  const STUBS = { react: React, 'react-i18next': { useTranslation: () => ({ t: (key, opts) => (opts ? `${key}:${JSON.stringify(opts)}` : key) }) } };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (STUBS[r] ? STUBS[r] : require(r)));
  return mod.exports.RoutedMessageCard;
})();

const CARD_MSG = { id: 'm1', from: 'Kevin', to: 'god', act: 'request', subject: 'a subject', body: 'one line body', requires_reply: false };

test('RoutedMessageCard: renders from, the act label, and "→ to" for real', () => {
  const html = renderToStaticMarkup(React.createElement(CARD, { m: CARD_MSG, open: false, onExpand: () => {} }));
  assert.match(html, />Kevin</, 'the sender');
  assert.match(html, />inboxScreen\.actRequest</, "the real act label key, via t()");
  assert.match(html, />→ god</, 'the recipient, arrow-prefixed');
});

test('RoutedMessageCard: the needs-reply chip renders ONLY when requires_reply is true (control: the false case has no chip at all)', () => {
  const withReply = renderToStaticMarkup(React.createElement(CARD, { m: { ...CARD_MSG, requires_reply: true }, open: false, onExpand: () => {} }));
  const withoutReply = renderToStaticMarkup(React.createElement(CARD, { m: CARD_MSG, open: false, onExpand: () => {} }));
  assert.match(withReply, /data-routed-needs-reply/);
  assert.doesNotMatch(withoutReply, /data-routed-needs-reply/, 'CONTROL: false must render no chip, not an empty one');
});

test('RoutedMessageCard: a body over FEED_CLAMP_LINES is clamped with "Show N more lines"; open=true shows it all', () => {
  const longBody = Array.from({ length: 7 }, (_, i) => `line ${i}`).join('\n');
  const closed = renderToStaticMarkup(React.createElement(CARD, { m: { ...CARD_MSG, body: longBody }, open: false, onExpand: () => {} }));
  assert.doesNotMatch(closed, /line 4/, 'line 5 onward is clamped away (0-indexed: lines 0-3 shown)');
  assert.match(closed, /inboxScreen\.showMoreLines:\{&quot;count&quot;:3\}/, 'the exact hidden count, via t()');
  const open = renderToStaticMarkup(React.createElement(CARD, { m: { ...CARD_MSG, body: longBody }, open: true, onExpand: () => {} }));
  assert.match(open, /line 6/, 'open=true shows the whole body');
  assert.doesNotMatch(open, /showMoreLines/, 'and no "show more" button once open');
});

test('RoutedMessageCard: a body at or under FEED_CLAMP_LINES is never clamped', () => {
  const shortBody = 'line 0\nline 1\nline 2\nline 3'; // exactly FEED_CLAMP_LINES
  const html = renderToStaticMarkup(React.createElement(CARD, { m: { ...CARD_MSG, body: shortBody }, open: false, onExpand: () => {} }));
  assert.doesNotMatch(html, /showMoreLine/, 'exactly at the limit: no clamp button');
});

test('RoutedMessageCard: file chips only for backtick-quoted, extension-bearing mentions; each carries the honest hover hint', () => {
  const html = renderToStaticMarkup(React.createElement(CARD, { m: { ...CARD_MSG, body: 'see `research/x.md` please' }, open: false, onExpand: () => {} }));
  assert.match(html, /data-routed-file="research\/x\.md"/);
  assert.match(html, /title="inboxScreen\.fileMentionHint"/, "the hint disclosing it's a mention, not an attachment");
  const noFiles = renderToStaticMarkup(React.createElement(CARD, { m: CARD_MSG, open: false, onExpand: () => {} }));
  assert.doesNotMatch(noFiles, /data-routed-file/);
});

// ── the wiring's exact shape, verified against the real source ──────────────

test('the Inbox queue list gained EVERYONE as its second entry, labelled inboxScreen.everyone (ASK ME reading its own inboxScreen.tabs.askMe key, per Kelly\'s A3)', () => {
  assert.match(src, /\{ key: 'ask-me', labelKey: 'inboxScreen\.tabs\.askMe', section: 'forYou', icon: 'ask' \},\s*\{ key: 'everyone', labelKey: 'inboxScreen\.everyone', section: 'everyone', icon: 'ledger' \}/);
  assert.match(src, /type InboxSubTab = 'ask-me' \| 'everyone';/);
  assert.match(src, /\{sub === 'everyone' && <RoutedMessagesFeed \/>\}/);
});

test('the left column groups rows by section, and a section with nothing in it draws nothing', () => {
  assert.match(src, /const rows = INBOX_TABS\.filter\(\(tb\) => tb\.section === section\.key\);\s*if \(rows\.length === 0\) return null;/);
  assert.match(src, /\{ key: 'forYou', labelKey: 'inboxScreen\.sectionForYou' \},\s*\{ key: 'everyone', labelKey: 'inboxScreen\.sectionEveryone' \}/);
});

test("the ask-me row's own count badge is gated on askMeWaitingCount > 0 (never a confident 0)", () => {
  assert.match(src, /\{tb\.key === 'ask-me' && askMeWaitingCount > 0 && \(/);
});

test("the right column's own header follows the SELECTED row (activeTab), not a fixed one", () => {
  assert.match(src, /const activeTab = INBOX_TABS\.find\(\(tb\) => tb\.key === sub\)!;/);
  assert.match(src, /data-inbox-active-header[\s\S]{0,300}\{t\(activeTab\.labelKey\)\}[\s\S]{0,300}\{rowSubtitle\(sub\)\}/);
});

test('the OUTER page header keeps ASK ME\'s own subtitle always (a page-level status, not tied to the selected queue) — everyoneSubtitle lives in the right column\'s own header instead', () => {
  const header = sliceBetween('<ProPageHeader pad data-inbox-header', '/>');
  assert.match(header, /subtitle=\{subtitle\}/, 'the outer header reads the plain subtitle prop, never activeSubtitle/rowSubtitle');
});

test('RoutedMessagesFeed fetches through hive.ts\'s OWN routedMessagesFeed reader (t-588\'s perf fix — see test/t588-routed-messages-perf.test.cjs), capped at its own hard limit', () => {
  assert.match(src, /setMessages\(await window\.cth\.hiveRoutedMessagesFeed\(40\)\)/);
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
