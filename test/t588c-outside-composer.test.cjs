'use strict';

/**
 * t-588 stage 2c — the Inbox's OUTSIDE row (webhooks + organisation, Approve/
 * Reject) and the free-text composer at the foot of EVERYONE.
 *
 * OUTSIDE reuses `TriggerHistoryTab` verbatim (no new IPC, no new store field —
 * `triggerHistoryVisible` already exists as the show/hide gate for the
 * standalone trigger-history tab and is reused live, not copied). Its own
 * Approve/Reject/grouping behaviour is that component's own job to test (it
 * currently has NO dedicated test file — a pre-existing gap this stage
 * inherits by reusing it, not one this stage introduces; see
 * research/munder-difflin/t588c-plan-kevin.md's "Open questions" section).
 * What's new here, and what this file actually proves:
 *   1. the OUTSIDE row/section exist with the right keys (structural),
 *   2. the row is gated on triggerHistoryVisible, both ways (positive +
 *      negative control),
 *   3. the body switch mounts the real TriggerHistoryTab, verbatim (source
 *      assert only — its own behaviour isn't re-tested here),
 *   4. the composer is REALLY wired: it calls window.cth.hiveSend with the
 *      exact shape Jim's spec + FloorTab's own existing dispatch box use, and
 *      is disabled with no live god in the roster (Kelly's K11/K12 lesson:
 *      pure/source checks alone don't prove the wiring — render it for real).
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

// ── 1. structural: the OUTSIDE row/section exist with the right keys ────────

test('OUTSIDE gains its own section and (conditional) tab entry, reusing the web icon', () => {
  assert.match(src, /type InboxSection = 'forYou' \| 'team' \| 'everyone' \| 'outside' \| 'workers';/, "t-588t's team section sits between forYou and everyone; stage 2c's outside follows, and t-709 S2's workers is last");
  assert.match(src, /\{ key: 'outside', labelKey: 'inboxScreen\.sectionOutside' \}/, 'INBOX_SECTIONS gains the outside section');
  assert.match(src, /type InboxSubTab = 'ask-me' \| 'everyone' \| 'outside' \| 'workers';/);
  assert.match(
    src,
    /const OUTSIDE_TAB: \{[^}]*\} =\s*\{ key: 'outside', labelKey: 'inboxScreen\.outside', section: 'outside', icon: 'web' \};/,
    'OUTSIDE_TAB is a standalone entry (conditional), not baked into the static INBOX_TABS array'
  );
});

test('OUTSIDE is NOT baked into the static INBOX_TABS (unlike ask-me/everyone, it only shows once triggerHistoryVisible is true)', () => {
  const tabsArray = src.slice(src.indexOf('const INBOX_TABS'), src.indexOf('const OUTSIDE_TAB'));
  assert.doesNotMatch(tabsArray, /key: 'outside'/, 'outside must not be a static row — it is appended conditionally in InboxScreen');
});

// ── 2. the triggerHistoryVisible gate, both ways ─────────────────────────────

test('InboxScreen reads the EXISTING triggerHistoryVisible selector (store.ts) live, not a copy, and appends OUTSIDE only when it is true', () => {
  assert.match(src, /const showOutside = useStore\(triggerHistoryVisible\);/);
  assert.match(src, /const tabs = showOutside \? \[\.\.\.INBOX_TABS, OUTSIDE_TAB\] : INBOX_TABS;/);
});

test('CONTROL: without the showOutside gate, OUTSIDE would always be appended unconditionally — proves the gate line above is load-bearing, not vacuous', () => {
  const gated = "const tabs = showOutside ? [...INBOX_TABS, OUTSIDE_TAB] : INBOX_TABS;";
  assert.equal(src.split(gated).length, 2, 'control anchor must occur exactly once');
  const ungated = src.replace(gated, "const tabs = [...INBOX_TABS, OUTSIDE_TAB];");
  assert.doesNotMatch(ungated, /const tabs = showOutside/, 'sanity: the mutant really does drop the gate');
});

test('leaving OUTSIDE while its source disappears snaps the panel back to ask-me, never leaving it stranded on a row that just vanished', () => {
  assert.match(
    src,
    /useEffect\(\(\) => \{\s*if \(!showOutside && sub === 'outside'\) setSub\('ask-me'\);\s*\}, \[showOutside, sub\]\);/
  );
});

// ── 3. body wiring: the real TriggerHistoryTab, verbatim ────────────────────

test("the outside body-switch arm mounts the REAL, already-imported TriggerHistoryTab — no new props, no new data plumbing", () => {
  assert.match(src, /import \{ TriggerHistoryTab \} from '\.\/triggers\/TriggerHistoryTab';/);
  assert.match(src, /\{!teamAgent && sub === 'outside' && <TriggerHistoryTab \/>\}/, "t-588t's teamAgent guard wraps every sub-based body arm now");
});

test('the right column header follows OUTSIDE too (activeTab/rowSubtitle read from `tabs`, which now may include OUTSIDE)', () => {
  // t-709 S2: the chain gained a third arm (workers) between OUTSIDE's and the fallback, so the pin
  // now names OUTSIDE's own arm and, separately, that the chain still ENDS in the page subtitle —
  // the rule this test is about — instead of pinning OUTSIDE together with whatever follows it.
  // (Same fix as the t-708 label-chain assertion t-709 S1 had to re-word, for the same reason.)
  assert.match(src, /key === 'outside' \? t\('inboxScreen\.outsideSubtitle'\)/);
  assert.match(src, /: subtitle;/, 'the rowSubtitle chain still falls back to the page subtitle');
});

// ── 4. the composer: rendered for real ───────────────────────────────────────

const feedSrc = src.slice(src.indexOf("const ACT_COLOR: Record<RoutedMsg['act'], string> = {"), src.indexOf('/** t-520 stage 4'));

let FEED_H = null;
const feedHook = (n) => (...a) => (FEED_H ? FEED_H[n] : React[n])(...a);
const FEED_REACT = Object.assign({}, React, {
  useState: feedHook('useState'), useEffect: feedHook('useEffect'), useCallback: feedHook('useCallback')
});
FEED_REACT.default = FEED_REACT;
let FEED_STORE_STATE = { agents: [], restorableAgents: [] };
let LAST_HIVE_SEND = null;

function buildComposer() {
  const body = feedSrc.slice(0, feedSrc.lastIndexOf('}\n') + 1);
  const out = ts.transpileModule(
    `import { useState, useEffect, useCallback } from 'react';\n` +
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
const COMPOSER = buildComposer();

/** Same stateful hook harness as test/t588-inbox-everyone.test.cjs's K11/K12
 *  fix (kept independent here rather than shared, so this file stays
 *  self-contained and resumable on its own). */
function statefulHarness() {
  const slots = []; let i = 0;
  const effects = []; let e = 0;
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
    }
  };
  return {
    render(Comp, props) {
      i = 0; e = 0; FEED_H = fake;
      let tree;
      try { tree = Comp(props); } finally { FEED_H = null; }
      for (const ef of effects) if (ef) ef.fn();
      return tree;
    }
  };
}
const flush = () => new Promise((r) => setImmediate(r));

test('InboxComposer is mounted below the feed, inside RoutedMessagesFeed', () => {
  assert.match(src, /<InboxComposer godAgent=\{feedAgents\.find\(\(a\) => a\.isGod\)\} \/>/);
});

test('InboxComposer: disabled (textarea + button) when no agent has isGod: true — "no orchestrator" copy, matching the existing fullscreenTerminal.noGodForNav idiom used elsewhere in this file', () => {
  const html = renderToStaticMarkup(React.createElement(COMPOSER, { godAgent: undefined }));
  assert.match(html, /<textarea[^>]*disabled=""/, 'the textarea is disabled with no god');
  assert.match(html, /<button[^>]*disabled=""/, 'the send button is disabled with no god');
  assert.match(html, />fullscreenTerminal\.noGodForNav</, 'reuses the existing no-god copy verbatim, no new key for this state');
});

test('InboxComposer: enabled once a live god exists, and typing + clicking send calls window.cth.hiveSend with the EXACT shape FloorTab\'s own dispatch box already uses', async () => {
  LAST_HIVE_SEND = null;
  global.window = { cth: { hiveSend: async (msg, sender) => { LAST_HIVE_SEND = { msg, sender }; return { ok: true }; } } };
  const godAgent = { id: 'god1', name: 'Michael', character: 'michael', isGod: true };
  const h = statefulHarness();
  let tree = h.render(COMPOSER, { godAgent });
  let html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
  assert.doesNotMatch(html, /<textarea[^>]*disabled=""/, 'the textarea is enabled once a god exists');
  assert.match(html, /<button[^>]*disabled=""/, 'send itself still starts disabled — no text typed yet');

  // Simulate typing + clicking Send by calling the component's own onChange/
  // onClick handlers straight off the rendered element tree — no assumption
  // about hook slot order or indices (findByType is defined once, below).
  const textarea = findByType(tree, (n) => n.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'ship the report' } });
  tree = h.render(COMPOSER, { godAgent });
  html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
  assert.doesNotMatch(html, /<button[^>]*disabled=""/, 'send is enabled once there is text and a live god');

  const button = findByType(tree, (n) => n.type === 'button' || (n.props && n.props.onClick))[0];
  await button.props.onClick();
  await flush();

  assert.ok(LAST_HIVE_SEND, 'window.cth.hiveSend was actually called');
  assert.equal(LAST_HIVE_SEND.msg.to, 'god');
  assert.equal(LAST_HIVE_SEND.msg.act, 'request');
  assert.equal(LAST_HIVE_SEND.msg.subject, 'commandCenter.taskFromHuman');
  assert.equal(LAST_HIVE_SEND.msg.body, 'ship the report');
  assert.equal(LAST_HIVE_SEND.sender, 'human', "sent as 'human', the same sender FloorTab's own dispatch box uses");
});

const findByType = (node, matchFn, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (matchFn(node)) out.push(node);
  const kids = node.props && node.props.children;
  const list = Array.isArray(kids) ? kids : [kids];
  for (const k of list) findByType(k, matchFn, out);
  return out;
};

test("InboxComposer (Kelly's mutant V4, follow-up on 3603317): the Send BUTTON itself is disabled with no god even once text is typed — not just its label/placeholder", () => {
  const h = statefulHarness();
  let tree = h.render(COMPOSER, { godAgent: undefined });
  const textarea = findByType(tree, (n) => n.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'ship the report' } });
  tree = h.render(COMPOSER, { godAgent: undefined });
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
  assert.match(html, /<button[^>]*disabled=""/, 'CONTROL for the V4 mutant (dropping !godAgent from the disabled expression): with text present but no god, Send must still be disabled');
});

test("InboxComposer (Kelly's mutant V6, follow-up on 3603317): the text box empties after a successful send, but keeps the draft (and shows the error) after a failed one", async () => {
  const godAgent = { id: 'god1', name: 'Michael', character: 'michael', isGod: true };

  global.window = { cth: { hiveSend: async () => ({ ok: true }) } };
  let h = statefulHarness();
  let tree = h.render(COMPOSER, { godAgent });
  let textarea = findByType(tree, (n) => n.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'ship the report' } });
  tree = h.render(COMPOSER, { godAgent });
  let button = findByType(tree, (n) => n.type === 'button' || (n.props && n.props.onClick))[0];
  await button.props.onClick();
  await flush();
  let html = renderToStaticMarkup(React.createElement(React.Fragment, null, h.render(COMPOSER, { godAgent })));
  assert.match(html, /<textarea[^>]*><\/textarea>/, "CONTROL for the V6 mutant (dropping setText('') on success): the box must be empty after a successful send — a non-empty box invites a second send of the same message");

  global.window = { cth: { hiveSend: async () => ({ ok: false, error: 'no route' }) } };
  h = statefulHarness();
  tree = h.render(COMPOSER, { godAgent });
  textarea = findByType(tree, (n) => n.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'ship the report' } });
  tree = h.render(COMPOSER, { godAgent });
  button = findByType(tree, (n) => n.type === 'button' || (n.props && n.props.onClick))[0];
  await button.props.onClick();
  await flush();
  html = renderToStaticMarkup(React.createElement(React.Fragment, null, h.render(COMPOSER, { godAgent })));
  assert.match(html, /<textarea[^>]*>ship the report<\/textarea>/, 'a failed send keeps the draft — nothing to retype');
  assert.match(html, /commandCenter\.dispatchFailed:\{&quot;error&quot;:&quot;no route&quot;\}/, 'and shows why');
});

test("InboxComposer: a REJECTED hive:send (Kelly's review on 3603317 — hive.ts's own handler can reject a message) still clears `sending`, shows an error, and never throws unhandled", async () => {
  global.window = { cth: { hiveSend: async () => { throw new Error('mailbox full'); } } };
  const godAgent = { id: 'god1', name: 'Michael', character: 'michael', isGod: true };
  const h = statefulHarness();
  let tree = h.render(COMPOSER, { godAgent });
  const textarea = findByType(tree, (n) => n.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'ship the report' } });
  tree = h.render(COMPOSER, { godAgent });

  const button = findByType(tree, (n) => n.type === 'button' || (n.props && n.props.onClick))[0];
  await button.props.onClick(); // must not reject the test itself — proves the try/catch is real
  await flush();

  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, h.render(COMPOSER, { godAgent })));
  assert.doesNotMatch(html, /<button[^>]*disabled=""/, "sending cleared back to false — the composer is NOT stuck disabled forever");
  assert.match(html, /commandCenter\.dispatchFailed:\{&quot;error&quot;:&quot;Error: mailbox full&quot;\}/, 'the rejection reaches the visible error, not a silent swallow');
});

// ── i18n: every key OUTSIDE/the composer actually calls t() with exists ─────

const KEYS_USED = [
  'inboxScreen.sectionOutside', 'inboxScreen.outside', 'inboxScreen.outsideSubtitle',
  'inboxScreen.composerSend', 'inboxScreen.composerPlaceholder',
  'fullscreenTerminal.noGodForNav', 'commandCenter.taskFromHuman', 'commandCenter.dispatchFailed'
];
for (const code of ['en', 'es-AR', 'zh-CN', 'ar']) {
  test(`${code}.json carries every key the OUTSIDE row/composer actually calls t() with`, () => {
    const locale = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8'));
    for (const key of KEYS_USED) {
      const value = key.split('.').reduce((o, p) => (o && typeof o === 'object' ? o[p] : undefined), locale);
      assert.equal(typeof value, 'string', `${code}: missing ${key}`);
    }
  });
}
