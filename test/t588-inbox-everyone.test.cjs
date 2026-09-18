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

const cardSrc = sliceBetween('function RoutedMessageCard(', '/** t-588t: how many routed messages a NARROWED feed');
const CARD = (() => {
  const out = ts.transpileModule(
    `import { useTranslation } from 'react-i18next';\n` +
    `import { SpritePortrait } from './SpritePortrait';\n` +
    `const ACT_COLOR = ${JSON.stringify(ACT_MAPS.ACT_COLOR)};\n` +
    `const ACT_LABEL_KEY = ${JSON.stringify(ACT_MAPS.ACT_LABEL_KEY)};\n` +
    `const FEED_CLAMP_LINES = 4;\n` +
    `const FEED_CLAMP_CHARS = 320;\n` +
    `${FILES.filesMentionedIn.toString()}\n` +
    `function relativeTime(iso, t) { return t('inboxScreen.timeAgo', { unit: 'STUB' }); }\n` + // t-588: real relativeTime is its own directly-tested function below; the card only needs SOMETHING here
    `export ${cardSrc.slice(0, cardSrc.lastIndexOf('}\n') + 1)}`,
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  );
  const STUBS = {
    react: React,
    'react-i18next': { useTranslation: () => ({ t: (key, opts) => (opts ? `${key}:${JSON.stringify(opts)}` : key), i18n: { language: 'en' } }) },
    './SpritePortrait': { SpritePortrait: ({ character }) => React.createElement('canvas', { 'data-avatar-character': character }) }
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (STUBS[r] ? STUBS[r] : require(r)));
  return mod.exports.RoutedMessageCard;
})();

// ── groupRepeats (B4), extracted and executed for real ────────────────────────
const groupSrc = sliceBetween('function groupRepeats(messages: RoutedMsg[]): GroupedRoutedMsg[] {', 'function relativeTime(');
const GROUP = loadModule('export ' + groupSrc.slice(0, groupSrc.lastIndexOf('}\n') + 1));
const rm = (id, from, to, subject, body) => ({ id, from, to, subject, body, act: 'request', requires_reply: false, created_at: id });

test('groupRepeats: identical CONSECUTIVE (from,to,subject,body) collapse into one entry with the real count', () => {
  const out = GROUP.groupRepeats([rm('3', 'scheduler', 'god', 's', 'b'), rm('2', 'scheduler', 'god', 's', 'b'), rm('1', 'scheduler', 'god', 's', 'b')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 3);
  assert.equal(out[0].id, '3', 'keeps the FIRST (newest, since the feed is already sorted newest-first) entry\'s own id');
});

test('groupRepeats: a DIFFERENT message in between breaks the run — never merges across unrelated traffic', () => {
  const out = GROUP.groupRepeats([rm('3', 'scheduler', 'god', 's', 'b'), rm('2', 'kevin', 'god', 'other', 'other'), rm('1', 'scheduler', 'god', 's', 'b')]);
  assert.equal(out.length, 3, 'CONTROL: without the consecutive-only rule, the two scheduler messages would wrongly merge across the unrelated one in between');
  assert.deepEqual(out.map((m) => m.count), [1, 1, 1]);
});

test('groupRepeats: messages that differ in ANY of from/to/subject/body are never merged', () => {
  assert.equal(GROUP.groupRepeats([rm('2', 'a', 'x', 's', 'b'), rm('1', 'b', 'x', 's', 'b')]).length, 2, 'different from');
  assert.equal(GROUP.groupRepeats([rm('2', 'a', 'x', 's', 'b'), rm('1', 'a', 'y', 's', 'b')]).length, 2, 'different to');
  assert.equal(GROUP.groupRepeats([rm('2', 'a', 'x', 's1', 'b'), rm('1', 'a', 'x', 's2', 'b')]).length, 2, 'different subject');
  assert.equal(GROUP.groupRepeats([rm('2', 'a', 'x', 's', 'b1'), rm('1', 'a', 'x', 's', 'b2')]).length, 2, 'different body');
});

test('groupRepeats: an empty feed stays empty', () => {
  assert.deepEqual(GROUP.groupRepeats([]), []);
});

// ── relativeTime, extracted and executed for real (B12) ──────────────────────
const timeFnSrc = sliceBetween('function relativeTime(iso: string, t: TFunction): string {', 'function inboxWho(');
const TIME = loadModule('export ' + timeFnSrc.slice(0, timeFnSrc.lastIndexOf('}\n') + 1));

test('relativeTime: "just now" under 45s, then m/h/d buckets, ago vs in', () => {
  const t = (key, opts) => (opts ? `${key}:${opts.unit}` : key);
  const now = new Date().toISOString();
  assert.equal(TIME.relativeTime(now, t), 'inboxScreen.timeJustNow');
  const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
  assert.equal(TIME.relativeTime(fiveMinAgo, t), 'inboxScreen.timeAgo:5m');
  const twoHoursFromNow = new Date(Date.now() + 2 * 3_600_000).toISOString();
  assert.equal(TIME.relativeTime(twoHoursFromNow, t), 'inboxScreen.timeIn:2h');
});

// ── inboxWho (B5), extracted and executed for real ────────────────────────────
const whoSrc = sliceBetween('function inboxWho(', 'function RoutedMessageCard(');
const WHO = loadModule('export ' + whoSrc.slice(0, whoSrc.lastIndexOf('}\n') + 1));
const AGENTS = [{ id: 'kevin', name: 'Kevin', character: 'kevin', isGod: false }, { id: 'michael', name: 'Michael', character: 'michael', isGod: true }];

test('inboxWho: broadcast gets its own translated word, never a name lookup', () => {
  assert.deepEqual(WHO.inboxWho('broadcast', AGENTS, [], (k) => k), { name: 'inboxScreen.broadcast', character: null });
});
test("inboxWho: 'human'/'god' resolve to the REAL god agent's own name + character", () => {
  assert.deepEqual(WHO.inboxWho('god', AGENTS, [], (k) => k), { name: 'Michael', character: 'michael' });
  assert.deepEqual(WHO.inboxWho('human', AGENTS, [], (k) => k), { name: 'Michael', character: 'michael' });
});
test('inboxWho: a known agent id resolves to its own name + character', () => {
  assert.deepEqual(WHO.inboxWho('kevin', AGENTS, [], (k) => k), { name: 'Kevin', character: 'kevin' });
});
test('inboxWho: an unresolvable id falls back to the raw id, never a blank (control: no god in the roster)', () => {
  assert.deepEqual(WHO.inboxWho('scheduler', AGENTS, [], (k) => k), { name: 'scheduler', character: null });
  assert.deepEqual(WHO.inboxWho('god', [], [], (k) => k), { name: 'god', character: null }, 'no god anywhere in the roster: falls back like any other unresolvable id');
});

const CARD_MSG = { id: 'm1', act: 'request', subject: 'a subject', body: 'one line body', requires_reply: false, count: 1, created_at: new Date().toISOString() };
const KEVIN_WHO = { name: 'Kevin', character: null };
const GOD_WHO = { name: 'god', character: null };
const cardProps = (over = {}) => ({ m: { ...CARD_MSG, ...over.m }, fromWho: over.fromWho ?? KEVIN_WHO, toWho: over.toWho ?? GOD_WHO, open: over.open ?? false, onExpand: over.onExpand ?? (() => {}) });

test('RoutedMessageCard: renders the RESOLVED from/to names (not raw ids), and the act label, for real', () => {
  const html = renderToStaticMarkup(React.createElement(CARD, cardProps()));
  assert.match(html, /data-routed-from[^>]*>Kevin</, 'the resolved sender name');
  assert.match(html, />inboxScreen\.actRequest</, "the real act label key, via t()");
  assert.match(html, /data-routed-to[^>]*>→ god</, 'the resolved recipient name, arrow-prefixed');
});

test('RoutedMessageCard: an avatar renders only when the resolved who has a character (never for broadcast/unresolvable ids)', () => {
  const withChar = renderToStaticMarkup(React.createElement(CARD, cardProps({ fromWho: { name: 'Kevin', character: 'kevin' } })));
  assert.match(withChar, /canvas/, 'sanity: something rendered for a real character (SpritePortrait IS stubbed in this harness — a fake canvas — per Kelly\'s review nit d, correcting this comment\'s earlier claim otherwise)');
  const noChar = renderToStaticMarkup(React.createElement(CARD, cardProps()));
  assert.doesNotMatch(noChar, /<canvas/, 'CONTROL: no character, no avatar canvas at all');
});

test("RoutedMessageCard: the repeat count ('N×') renders ONLY when count > 1 (never a confident '1×')", () => {
  const repeated = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { count: 3 } })));
  const single = renderToStaticMarkup(React.createElement(CARD, cardProps()));
  assert.match(repeated, /data-routed-count[^>]*>inboxScreen\.repeatCount:\{&quot;count&quot;:3\}</);
  assert.doesNotMatch(single, /data-routed-count/, 'CONTROL: count === 1 renders no badge at all');
});

test('RoutedMessageCard: the needs-reply chip renders ONLY when requires_reply is true (control: the false case has no chip at all)', () => {
  const withReply = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { requires_reply: true } })));
  const withoutReply = renderToStaticMarkup(React.createElement(CARD, cardProps()));
  assert.match(withReply, /data-routed-needs-reply/);
  assert.doesNotMatch(withoutReply, /data-routed-needs-reply/, 'CONTROL: false must render no chip, not an empty one');
});

test('RoutedMessageCard: a body over FEED_CLAMP_LINES gets a REAL CSS line-clamp (full text still in the DOM) + the EXACT hidden-line count; open=true drops the clamp', () => {
  const longBody = Array.from({ length: 7 }, (_, i) => `line ${i}`).join('\n');
  const closed = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { body: longBody } })));
  assert.match(closed, /line 6/, 'the FULL body is still in the DOM — CSS does the visual clamping, not string slicing (this is the actual B7 fix)');
  assert.match(closed, /-webkit-line-clamp:4/, 'the real CSS clamp property, at FEED_CLAMP_LINES');
  assert.match(closed, /inboxScreen\.showMoreLines:\{&quot;count&quot;:3\}/, 'the exact hidden-line count, via t() — real newlines give us an exact number');
  const open = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { body: longBody }, open: true })));
  assert.doesNotMatch(open, /-webkit-line-clamp/, 'open=true: no clamp style at all');
  assert.doesNotMatch(open, /showMoreLines/, 'and no "show more" button once open');
});

test('RoutedMessageCard: a body at or under FEED_CLAMP_LINES/FEED_CLAMP_CHARS is never clamped', () => {
  const shortBody = 'line 0\nline 1\nline 2\nline 3'; // exactly FEED_CLAMP_LINES, well under FEED_CLAMP_CHARS
  const html = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { body: shortBody } })));
  assert.doesNotMatch(html, /showMoreLine/, 'exactly at the limit: no clamp button');
  assert.doesNotMatch(html, /-webkit-line-clamp/, 'and no clamp style either');
});

test('RoutedMessageCard: a body with NO newlines at all, but long, clamps too (B7\'s actual bug — the OLD \\n-count alone never caught this) and reads "Show more" with no guessed count', () => {
  const oneHugeLine = 'x'.repeat(400); // no \n at all, well over FEED_CLAMP_CHARS
  const html = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { body: oneHugeLine } })));
  assert.match(html, /-webkit-line-clamp:4/, 'FEED_CLAMP_CHARS alone triggers the clamp with zero real newlines');
  assert.match(html, />inboxScreen\.showMore</, 'no fake per-line count when there is nothing real to count');
  assert.doesNotMatch(html, /showMoreLines/, 'never the counted variant here — that would be a guess, not a fact');
});

test('RoutedMessageCard: file chips only for backtick-quoted, extension-bearing mentions; each carries the honest hover hint', () => {
  const html = renderToStaticMarkup(React.createElement(CARD, cardProps({ m: { body: 'see `research/x.md` please' } })));
  assert.match(html, /data-routed-file="research\/x\.md"/);
  assert.match(html, /title="inboxScreen\.fileMentionHint"/, "the hint disclosing it's a mention, not an attachment");
  const noFiles = renderToStaticMarkup(React.createElement(CARD, cardProps()));
  assert.doesNotMatch(noFiles, /data-routed-file/);
});

// ── RoutedMessagesFeed itself, RENDERED — Kelly's follow-up: two mutants (K11
// dropping groupRepeats, K12 swapping fromWho/toWho) survived every test above
// because they only exercise the pure pieces in isolation, never the feed's
// OWN wiring. This loads the REAL RoutedMessagesFeed (+ everything it closes
// over: ACT_COLOR/ACT_LABEL_KEY/the clamp constants/filesMentionedIn/
// groupRepeats/relativeTime/inboxWho/RoutedMessageCard, all contiguous in the
// real source) and renders it through a stateful hook harness so the async
// fetch effect actually runs and its result actually reaches the DOM. ──────

const feedSrc = sliceBetween("const ACT_COLOR: Record<RoutedMsg['act'], string> = {", '/** t-520 stage 4');
let FEED_H = null;
const feedHook = (n) => (...a) => (FEED_H ? FEED_H[n] : React[n])(...a);
const FEED_REACT = Object.assign({}, React, {
  useState: feedHook('useState'), useEffect: feedHook('useEffect'), useCallback: feedHook('useCallback'),
  // t-669: RoutedMessagesFeed grew a scroll-anchor ref + layout effect.
  useRef: feedHook('useRef'), useLayoutEffect: feedHook('useLayoutEffect')
});
FEED_REACT.default = FEED_REACT;
let FEED_STORE_STATE = { agents: [], restorableAgents: [] };
/** Build a real RoutedMessagesFeed from `body` (the real source by default, or
 *  a mutant of it) — used by both the positive render test and the K12 control. */
function buildFeed(body = feedSrc.slice(0, feedSrc.lastIndexOf('}\n') + 1)) {
  const out = ts.transpileModule(
    `import { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';\n` +
    `import { useTranslation } from 'react-i18next';\n` +
    `import { useStore } from '@/store/store';\n` +
    `import { SpritePortrait } from './SpritePortrait';\n` +
    `import { whenVisible } from '@/hooks/whenVisible';\n` +
    `import { PixelButton } from './PixelButton';\n` +
    `import { isComposingKey } from '@shared/imeGuard';\n` +
    body +
    `\nexport { RoutedMessagesFeed, InboxComposer };`,
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  );
  const STUBS = {
    react: FEED_REACT,
    'react-i18next': { useTranslation: () => ({ t: (key, opts) => (opts ? `${key}:${JSON.stringify(opts)}` : key), i18n: { language: 'en' } }) },
    '@/store/store': { useStore: (selector) => selector(FEED_STORE_STATE) },
    './SpritePortrait': { SpritePortrait: ({ character }) => React.createElement('canvas', { 'data-avatar-character': character }) },
    '@/hooks/whenVisible': { whenVisible: (f) => f },
    './PixelButton': { PixelButton: ({ children, ...rest }) => React.createElement('button', rest, children) },
    '@shared/imeGuard': { isComposingKey: () => false }
  };
  const mod = { exports: {} };
  const localRequire = (r) => (STUBS[r] ? STUBS[r] : require(r));
  const fn = new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText);
  fn(mod, mod.exports, localRequire, () => 0, () => {});
  return mod.exports.RoutedMessagesFeed;
}
/** Same loader, but hands back InboxComposer directly (t-588 stage 2c) — for
 *  tests that want to render just the composer without the feed around it. */
function buildComposer(body = feedSrc.slice(0, feedSrc.lastIndexOf('}\n') + 1)) {
  const out = ts.transpileModule(
    `import { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';\n` +
    `import { useTranslation } from 'react-i18next';\n` +
    `import { useStore } from '@/store/store';\n` +
    `import { SpritePortrait } from './SpritePortrait';\n` +
    `import { whenVisible } from '@/hooks/whenVisible';\n` +
    `import { PixelButton } from './PixelButton';\n` +
    `import { isComposingKey } from '@shared/imeGuard';\n` +
    body +
    `\nexport { InboxComposer };`,
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  );
  const STUBS = {
    react: FEED_REACT,
    'react-i18next': { useTranslation: () => ({ t: (key, opts) => (opts ? `${key}:${JSON.stringify(opts)}` : key), i18n: { language: 'en' } }) },
    '@/store/store': { useStore: (selector) => selector(FEED_STORE_STATE) },
    './SpritePortrait': { SpritePortrait: ({ character }) => React.createElement('canvas', { 'data-avatar-character': character }) },
    '@/hooks/whenVisible': { whenVisible: (f) => f },
    './PixelButton': { PixelButton: ({ children, ...rest }) => React.createElement('button', rest, children) },
    '@shared/imeGuard': { isComposingKey: () => false }
  };
  const mod = { exports: {} };
  const localRequire = (r) => (STUBS[r] ? STUBS[r] : require(r));
  const fn = new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText);
  fn(mod, mod.exports, localRequire, () => 0, () => {});
  return mod.exports.InboxComposer;
}
const FEED = buildFeed();
const COMPOSER = buildComposer();

/** A minimal stateful mount: unlike t582's mount() (fresh slots every call, for
 *  a single synchronous settle), this KEEPS slots across calls so a render
 *  after an awaited async effect sees the state that effect set. */
function statefulHarness() {
  const slots = []; let i = 0;
  const effects = []; let e = 0;
  const layoutEffects = []; let le = 0;
  const refs = []; let r = 0;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { slots[k] = typeof v === 'function' ? v(slots[k]) : v; }];
    },
    useCallback: (f) => f,
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps };
    },
    // t-669: layout effects flush right after render, same as regular
    // effects in this simulation (no real paint timing to distinguish).
    useLayoutEffect(fn, deps) {
      const k = le++, prev = layoutEffects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) layoutEffects[k] = { fn, deps };
    },
    // A stable object across renders — no real DOM to attach to here, so
    // `.current` stays whatever the initial value was (null for the scroll
    // ref), which is exactly what a component sees before a ref attaches.
    useRef(init) {
      const k = r++;
      if (!(k in refs)) refs[k] = { current: init };
      return refs[k];
    }
  };
  return {
    render(Comp, props) {
      i = 0; e = 0; le = 0; r = 0; FEED_H = fake;
      let tree;
      try { tree = Comp(props); } finally { FEED_H = null; }
      for (const ef of layoutEffects) if (ef) { ef.fn(); }
      for (const ef of effects) if (ef) { ef.fn(); }
      return tree;
    }
  };
}
const flush = () => new Promise((r) => setImmediate(r));

test("RoutedMessagesFeed (rendered): groupRepeats and inboxWho are ACTUALLY wired in — two adjacent identical messages (distinct ids) render as ONE card with '2×', and from/to are never swapped (Kelly's K11/K12 mutant survivors)", async () => {
  FEED_STORE_STATE = {
    agents: [{ id: 'kevin', name: 'Kevin', character: 'kevin', isGod: false }],
    restorableAgents: []
  };
  global.window = {
    cth: {
      hiveRoutedMessagesFeed: async () => [
        { id: 'm2', from: 'kevin', to: 'scheduler', act: 'inform', subject: 's', body: 'b', requires_reply: false, created_at: '2026-01-01T00:00:02.000Z' },
        { id: 'm1', from: 'kevin', to: 'scheduler', act: 'inform', subject: 's', body: 'b', requires_reply: false, created_at: '2026-01-01T00:00:01.000Z' }
      ]
    }
  };
  const h = statefulHarness();
  h.render(FEED, {}); // initial mount: fires the effect, which calls the (unresolved) async refresh()
  await flush(); // let hiveRoutedMessagesFeed's promise resolve and setMessages run
  const tree = h.render(FEED, {}); // re-render now that state has the fetched messages
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));

  assert.equal((html.match(/data-routed-message=/g) || []).length, 1, 'K11: two identical-content messages must render as ONE card, not two — groupRepeats really is called');
  assert.match(html, /data-routed-count[^>]*>inboxScreen\.repeatCount:\{&quot;count&quot;:2\}</, 'and it carries the real "2×" count');
  assert.match(html, /data-routed-from[^>]*>Kevin</, "K12: the SENDER's name (Kevin, from resolving m.from) in the from slot");
  assert.match(html, /data-routed-to[^>]*>→ scheduler</, "K12: the RECIPIENT's id (scheduler, from resolving m.to — falls back to the raw id since it isn't in the roster) in the to slot, never swapped with from");
});

test('CONTROL (K12): swapping fromWho={inboxWho(m.to, …)} would show the RECIPIENT where the sender belongs — this is the exact mutant Kelly found surviving, now caught', async () => {
  const body = feedSrc.slice(0, feedSrc.lastIndexOf('}\n') + 1);
  const mutantSrc = "fromWho={inboxWho(m.from, feedAgents, feedRestorable, t)}";
  assert.equal(body.split(mutantSrc).length, 2, 'control anchor must occur exactly once');
  const MutatedFeed = buildFeed(body.replace(mutantSrc, "fromWho={inboxWho(m.to, feedAgents, feedRestorable, t)}"));

  FEED_STORE_STATE = { agents: [{ id: 'kevin', name: 'Kevin', character: 'kevin', isGod: false }], restorableAgents: [] };
  global.window = { cth: { hiveRoutedMessagesFeed: async () => [
    { id: 'm1', from: 'kevin', to: 'scheduler', act: 'inform', subject: 's', body: 'b', requires_reply: false, created_at: '2026-01-01T00:00:01.000Z' }
  ] } };
  const h = statefulHarness();
  h.render(MutatedFeed, {});
  await flush();
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, h.render(MutatedFeed, {})));
  assert.match(html, /data-routed-from[^>]*>scheduler</, 'WITHOUT the real wiring, the recipient (scheduler) wrongly shows up as the sender');
});

// ── the wiring's exact shape, verified against the real source ──────────────

test('the Inbox queue list gained EVERYONE as its second entry, labelled inboxScreen.everyone (ASK ME reading its own inboxScreen.tabs.askMe key, per Kelly\'s A3)', () => {
  // t-709 S2: a third static row (the workers console) follows EVERYONE, with its own comment between
  // them — so the two pinned rows stay adjacent-in-order but no longer adjacent-in-text.
  assert.match(src, /\{ key: 'ask-me', labelKey: 'inboxScreen\.tabs\.askMe', section: 'forYou', icon: 'ask' \},\s*\{ key: 'everyone', labelKey: 'inboxScreen\.everyone', section: 'everyone', icon: 'ledger' \}/);
  assert.match(src, /type InboxSubTab = 'ask-me' \| 'everyone' \| 'outside' \| 'workers';/, 'stage 2c widened this to add outside; t-709 S2 added workers — see t588c-outside-composer and t709b-teams-page');
  assert.match(src, /\{!teamAgent && sub === 'everyone' && <RoutedMessagesFeed query=\{query\} \/>\}/); // t-588t: the search narrows it; a team row replaces it
});

test('the left column groups rows by section, and a section with nothing in it draws nothing (rows now come from `tabs`, stage 2c\'s conditional OUTSIDE-augmented list, not the static INBOX_TABS — see test/t588c-outside-composer.test.cjs)', () => {
  assert.match(src, /const rows = tabs\.filter\(\(tb\) => tb\.section === section\.key\);\s*if \(rows\.length === 0\) return null;/);
  assert.match(src, /\{ key: 'forYou', labelKey: 'inboxScreen\.sectionForYou' \},\s*\{ key: 'team', labelKey: 'inboxScreen\.sectionTeam' \}, \/\/ [^\n]*\n\s*\{ key: 'everyone', labelKey: 'inboxScreen\.sectionEveryone' \},\s*\{ key: 'outside', labelKey: 'inboxScreen\.sectionOutside' \},/); // t-588t's team between forYou/everyone, stage 2c's outside — and t-709 S2's workers after it (the trailing comma is what pins outside as NOT last any more)
});

test("the ask-me row's own count badge is gated on askMeWaitingCount > 0 (never a confident 0)", () => {
  assert.match(src, /\{tb\.key === 'ask-me' && askMeWaitingCount > 0 && \(/);
});

test("the right column's own header follows the SELECTED row (activeTab), not a fixed one (activeTab now comes from `tabs`, stage 2c's conditional list — see test/t588c-outside-composer.test.cjs)", () => {
  assert.match(src, /const activeTab = tabs\.find\(\(tb\) => tb\.key === sub\)!;/);
  // t-588t: a selected team row heads it with the agent's name instead (t588t-inbox-team-search renders that).
  assert.match(src, /data-inbox-active-header[\s\S]{0,300}\{teamAgent \? teamAgent\.name : t\(activeTab\.labelKey\)\}[\s\S]{0,300}: rowSubtitle\(sub\)\}/);
});

test('the OUTER page header keeps ASK ME\'s own subtitle always (a page-level status, not tied to the selected queue) — everyoneSubtitle lives in the right column\'s own header instead', () => {
  const header = sliceBetween('<ProPageHeader pad data-inbox-header', '/>');
  assert.match(header, /subtitle=\{subtitle\}/, 'the outer header reads the plain subtitle prop, never activeSubtitle/rowSubtitle');
});

test('RoutedMessagesFeed fetches through hive.ts\'s OWN routedMessagesFeed reader (t-588\'s perf fix — see test/t588-routed-messages-perf.test.cjs), capped at its own hard limit', () => {
  // t-588t: 40 for the plain feed; a team thread or a search reads FEED_NARROW_LIMIT, then filters.
  assert.match(src, /const limit = narrowed \? FEED_NARROW_LIMIT : 40;/);
  assert.match(src, /setMessages\(await window\.cth\.hiveRoutedMessagesFeed\(limit\)\)/);
});

test('the body clamp reads FEED_CLAMP_LINES/FEED_CLAMP_CHARS, not a magic number re-typed at the call site', () => {
  assert.match(src, /const FEED_CLAMP_LINES = 4;/);
  assert.match(src, /const FEED_CLAMP_CHARS = 320;/);
  assert.match(src, /lineCount > FEED_CLAMP_LINES/);
  assert.match(src, /m\.body\.length > FEED_CLAMP_CHARS/);
  assert.match(src, /WebkitLineClamp: FEED_CLAMP_LINES/);
});

test('the empty state shows only once the feed has loaded and is genuinely empty (never during the initial null/loading state)', () => {
  assert.match(src, /\{shown && shown\.length === 0 && \(/, 'gated on the loaded (then filtered) feed, not just falsy'); // t-588t: shown = messages filtered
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
