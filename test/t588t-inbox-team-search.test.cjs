'use strict';

/**
 * t-588t — the Inbox's left column gains YOUR TEAM ("Tu equipo": one row per live
 * agent, the orchestrator first) and a "Buscar mensajes" search box. Selecting a team
 * row shows that agent's real thread (every routed message from or to it) in the right
 * panel; the search narrows whichever feed is showing (typed from ASK ME, it moves to
 * EVERYONE). Both filter hive.ts's routed feed in the renderer (filterRoutedFeed);
 * routedMessagesFeed itself is untouched (Dwight's t-588d).
 *
 * Held here, each for real:
 *   - the pure pieces (filterRoutedFeed, teamRows), sliced from the real source;
 *   - the REAL RoutedMessagesFeed, rendered through a stateful hook harness (039a32c's
 *     style): what it fetches (40 plain, FEED_NARROW_LIMIT narrowed), which cards reach
 *     the DOM for an agent / a query, and each empty state;
 *   - the REAL InboxScreen, rendered the same way with its children stubbed: team rows,
 *     clicking one, typing a search from ASK ME, and going back to a queue row.
 * NOT held: a real Electron window, and the main-process feed (t588-routed-messages-perf).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx'), 'utf8');

function sliceBetween(startMark, endMark) {
  const a = src.indexOf(startMark);
  assert.ok(a !== -1, `missing ${startMark}`);
  const b = src.indexOf(endMark, a);
  assert.ok(b > a, `missing ${endMark} after ${startMark}`);
  return src.slice(a, b);
}
function compile(tsSource, stubs, jsx = false) {
  const out = ts.transpileModule(tsSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, ...(jsx ? { jsx: ts.JsxEmit.ReactJSX } : {}) }
  });
  const mod = { exports: {} };
  const localRequire = (r) => (stubs && stubs[r] ? stubs[r] : require(r));
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText)(mod, mod.exports, localRequire, () => 0, () => {});
  return mod.exports;
}

// ── the pure pieces ─────────────────────────────────────────────────────────
const pureSrc = sliceBetween('/** t-588t: how many routed messages a NARROWED feed', 'function RoutedMessagesFeed(');
const P = compile(pureSrc + '\nexport { FEED_NARROW_LIMIT, filterRoutedFeed, teamRows };');

const M = (id, from, to, subject = 's', body = 'b') => ({ id, from, to, act: 'inform', subject, body, requires_reply: false, created_at: '2026-01-01T00:00:00.000Z' });
const FEED = [
  M('1', 'kevin', 'god', 'Deploy plan', 'build is green'),
  M('2', 'god', 'kevin', 'Re: deploy', 'ok'),
  M('3', 'jim', 'dwight', 'Locales', 'parity 1670'),
  M('4', 'human', 'god', 'Question', 'where is the report?'),
  M('5', 'dwight', 'kevin', 'hi', 'see research/x.md'),
  M('6', 'jim', 'god-mt1', 'direct', 'to the orchestrator by its own id')
];
const ids = (list) => list.map((m) => m.id);

test('filterRoutedFeed: an agent\'s thread is every message FROM or TO it, in the feed\'s own order', () => {
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'kevin', isGod: false } })), ['1', '2', '5']);
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'jim', isGod: false } })), ['3', '6']);
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'pam', isGod: false } })), [], 'an agent nobody wrote to: an empty thread, never the whole feed');
});

test("filterRoutedFeed: the orchestrator's thread also takes its 'god' alias (a message to 'god' is a message to it)", () => {
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'god-mt1', isGod: true } })), ['1', '2', '4', '6']);
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'god-mt1', isGod: false } })), ['6'], 'CONTROL: without isGod only its own id matches');
});

test('filterRoutedFeed: a query is case-insensitive and trimmed, over subject, body, both ids and the resolved names', () => {
  const nameOf = (id) => ({ kevin: 'Kevin Malone', god: 'Michael', 'god-mt1': 'Michael' }[id] ?? id);
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: '  DEPLOY  ' })), ['1', '2'], 'subject');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: 'parity' })), ['3'], 'body');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: 'dwight' })), ['3', '5'], 'an id at either end');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: 'malone', nameOf })), ['1', '2', '5'], 'a resolved name');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: 'malone' })), [], 'CONTROL: names are only searched through nameOf');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { query: '   ' })), ids(FEED), 'a blank query filters nothing');
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, {})), ids(FEED));
});

test('filterRoutedFeed: an agent AND a query narrow together (the search inside a team thread)', () => {
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'kevin', isGod: false }, query: 'deploy' })), ['1', '2']);
  assert.deepEqual(ids(P.filterRoutedFeed(FEED, { agent: { id: 'jim', isGod: false }, query: 'deploy' })), []);
});

test('teamRows: every live agent, the orchestrator first, then the roster order; archived agents never', () => {
  const rows = P.teamRows([{ id: 'k' }, { id: 'g', isGod: true }, { id: 'a', archived: true }, { id: 'j' }]);
  assert.deepEqual(rows.map((a) => a.id), ['g', 'k', 'j']);
  assert.deepEqual(P.teamRows([]), []);
});

// ── a stateful hook harness (039a32c's style): slots survive re-renders ────────
let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const HOOK_REACT = Object.assign({}, React, {
  useState: hook('useState'), useEffect: hook('useEffect'), useCallback: hook('useCallback'),
  // t-669: RoutedMessagesFeed grew a scroll-anchor ref + layout effect.
  useRef: hook('useRef'), useLayoutEffect: hook('useLayoutEffect')
});
HOOK_REACT.default = HOOK_REACT;
function statefulHarness() {
  const slots = []; let i = 0;
  const effects = []; let e = 0;
  const cbs = []; let c = 0;
  const layoutEffects = []; let le = 0;
  const refs = []; let r = 0;
  const same = (a, b) => !!a && !!b && a.length === b.length && a.every((d, j) => Object.is(d, b[j]));
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { slots[k] = typeof v === 'function' ? v(slots[k]) : v; }];
    },
    // Like React: the same function while its deps are the same, so an effect keyed on it
    // does not re-run on every render (a real double fetch would then show up as one).
    useCallback(fn, deps) {
      const k = c++;
      if (cbs[k] && same(deps, cbs[k].deps)) return cbs[k].fn;
      cbs[k] = { fn, deps };
      return fn;
    },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) { effects[k] = { fn, deps, fresh: true }; }
    },
    // t-669: layout effects flush right after render, same as regular
    // effects in this simulation (no real paint timing to distinguish).
    useLayoutEffect(fn, deps) {
      const k = le++, prev = layoutEffects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) { layoutEffects[k] = { fn, deps, fresh: true }; }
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
      i = 0; e = 0; c = 0; le = 0; r = 0; H = fake;
      let tree;
      try { tree = Comp(props); } finally { H = null; }
      for (const ef of layoutEffects) if (ef && ef.fresh) { ef.fresh = false; ef.fn(); }
      for (const ef of effects) if (ef && ef.fresh) { ef.fresh = false; ef.fn(); }
      return tree;
    }
  };
}
const flush = () => new Promise((r) => setImmediate(r));
const html = (tree) => renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
let STORE = { agents: [], restorableAgents: [] };
const T = { useTranslation: () => ({ t: (key, opts) => (opts ? `${key}:${JSON.stringify(opts)}` : key), i18n: { language: 'en' } }) };
const BASE_STUBS = {
  react: HOOK_REACT,
  'react-i18next': T,
  '@/store/store': { useStore: (selector) => selector(STORE) },
  './SpritePortrait': { SpritePortrait: ({ character }) => React.createElement('canvas', { 'data-avatar-character': character }) },
  '@/hooks/whenVisible': { whenVisible: (f) => f }
};

// ── the REAL RoutedMessagesFeed, rendered ─────────────────────────────────────
const feedSrc = sliceBetween("const ACT_COLOR: Record<RoutedMsg['act'], string> = {", '/** t-520 stage 4');
const FEED_COMP = compile(
  "import { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';\nimport { useTranslation } from 'react-i18next';\n" +
  "import { useStore } from '@/store/store';\nimport { SpritePortrait } from './SpritePortrait';\nimport { whenVisible } from '@/hooks/whenVisible';\n" +
  "import { PixelButton } from './PixelButton';\nimport { isComposingKey } from '@shared/imeGuard';\n" +
  feedSrc.slice(0, feedSrc.lastIndexOf('}\n') + 1) + '\nexport { RoutedMessagesFeed };',
  { ...BASE_STUBS, './PixelButton': { PixelButton: ({ children, ...rest }) => React.createElement('button', rest, children) }, '@shared/imeGuard': { isComposingKey: () => false } },
  true
).RoutedMessagesFeed;

async function renderFeed(props, feed = FEED) {
  const limits = [];
  STORE = { agents: [{ id: 'kevin', name: 'Kevin', character: 'kevin', isGod: false }], restorableAgents: [] };
  global.window = { cth: { hiveRoutedMessagesFeed: async (limit) => { limits.push(limit); return feed; } } };
  const h = statefulHarness();
  h.render(FEED_COMP, props);
  await flush();
  return { out: html(h.render(FEED_COMP, props)), limits };
}
const cards = (out) => [...out.matchAll(/data-routed-message="([^"]+)"/g)].map((x) => x[1]);

test('RoutedMessagesFeed (rendered): the plain feed reads the newest 40 and shows them all', async () => {
  const { out, limits } = await renderFeed({});
  assert.deepEqual(limits, [40]);
  assert.deepEqual(cards(out), ids(FEED));
});

test('RoutedMessagesFeed (rendered): a team thread reads further back (FEED_NARROW_LIMIT) and shows ONLY that agent\'s messages', async () => {
  const { out, limits } = await renderFeed({ agent: { id: 'kevin', isGod: false, name: 'Kevin' } });
  assert.deepEqual(limits, [P.FEED_NARROW_LIMIT]);
  assert.ok(P.FEED_NARROW_LIMIT > 40);
  assert.deepEqual(cards(out), ['1', '2', '5']);
});

test('RoutedMessagesFeed (rendered): a search narrows the feed, names included (via inboxWho)', async () => {
  const { out, limits } = await renderFeed({ query: 'deploy' });
  assert.deepEqual(limits, [P.FEED_NARROW_LIMIT]);
  assert.deepEqual(cards(out), ['1', '2']);
  const byName = await renderFeed({ query: 'KEVIN' });
  assert.deepEqual(cards(byName.out), ['1', '2', '5'], "'Kevin' is the resolved name of the id kevin");
});

test('RoutedMessagesFeed (rendered): each empty state says what is empty — no match, an empty thread, an empty floor', async () => {
  const noMatch = await renderFeed({ agent: { id: 'jim', isGod: false, name: 'Jim' }, query: 'zzz' });
  assert.deepEqual(cards(noMatch.out), []);
  assert.ok(noMatch.out.includes('inboxScreen.searchEmpty:{&quot;query&quot;:&quot;zzz&quot;,&quot;n&quot;:300}'), noMatch.out);
  const emptyThread = await renderFeed({ agent: { id: 'pam', isGod: false, name: 'Pam' } });
  assert.ok(emptyThread.out.includes('inboxScreen.teamEmpty:{&quot;name&quot;:&quot;Pam&quot;,&quot;n&quot;:300}'), emptyThread.out);
  const emptyFloor = await renderFeed({}, []);
  assert.match(emptyFloor.out, /data-routed-empty[^>]*>inboxScreen\.empty</);
});

// t-588u (Kelly's nit 3): 'human' is the orchestrator too — inboxWho shows it under its name.
test("t588u: the orchestrator's thread also takes the 'human' alias, from or to", () => {
  const feed = [M('a', 'human', 'kevin'), M('b', 'kevin', 'human'), M('c', 'jim', 'dwight'), M('d', 'god', 'jim')];
  assert.deepEqual(ids(P.filterRoutedFeed(feed, { agent: { id: 'god-mt1', isGod: true } })), ['a', 'b', 'd']);
  assert.deepEqual(ids(P.filterRoutedFeed(feed, { agent: { id: 'god-mt1', isGod: false } })), [], 'CONTROL: not the orchestrator, no alias');
  assert.deepEqual(ids(P.filterRoutedFeed(feed, { agent: { id: 'kevin', isGod: false } })), ['a', 'b'], 'the other end still sees it');
});

// t-588u (Kelly's nit 2): the empty states name the window they looked at.
test('t588u (rendered): both narrowed empty states get n = FEED_NARROW_LIMIT, the plain one none', async () => {
  const q = await renderFeed({ query: 'zzz' });
  assert.ok(q.out.includes(`,&quot;n&quot;:${P.FEED_NARROW_LIMIT}}`), q.out);
  const th = await renderFeed({ agent: { id: 'pam', isGod: false, name: 'Pam' } });
  assert.ok(th.out.includes(`,&quot;n&quot;:${P.FEED_NARROW_LIMIT}}`), th.out);
});

// ── the REAL InboxScreen, rendered, its children stubbed ──────────────────────
const screenSrc = sliceBetween('type InboxSection =', '/** Every hive message this floor has ever routed');
const teamRowsSrc = sliceBetween('/** t-588t: the YOUR TEAM rows', 'function RoutedMessagesFeed(');
const SEEN = [];
let SHOW_OUTSIDE = false;
// t-709 S2: the stub map is a named const now, because the negative control below compiles a SECOND,
// deliberately broken InboxScreen and must give it exactly the same stubs — a hand-copied second map
// is precisely how a control ends up testing something other than what it claims.
const SCREEN_STUBS = {
    ...BASE_STUBS,
    // t-588 stage 2c: InboxScreen also reads triggerHistoryVisible now — a plain
    // named export (not a selector picked out of a bigger store module here), so
    // this stub can be flipped per-test via SHOW_OUTSIDE without re-touching STORE.
    '@/store/store': { useStore: (selector) => selector(STORE), triggerHistoryVisible: () => SHOW_OUTSIDE },
    './__stubs': {
      ProPageHeader: (p) => React.createElement('header', { 'data-inbox-header': true }, p.title),
      Icon: () => React.createElement('i'),
      AskMeTab: () => React.createElement('div', { 'data-stub': 'AskMeTab' }),
      RoutedMessagesFeed: (p) => { SEEN.push(p); return React.createElement('div', { 'data-stub': 'Feed', 'data-agent': p.agent ? p.agent.id : '', 'data-query': p.query ?? '' }); },
      // t-709 S2: the Slack ephemeral-worker console is a row of this screen now. Stubbed like the
      // others so the tests below can SELECT that row and see whether anything actually mounts behind
      // it — without this, the compiled slice references an undefined WorkersTab and only blows up on
      // the first test that clicks it.
      WorkersTab: () => React.createElement('div', { 'data-stub': 'WorkersTab' })
    },
    './triggers/TriggerHistoryTab': { TriggerHistoryTab: () => React.createElement('div', { 'data-stub': 'TriggerHistoryTab' }) }
};

const SCREEN = compile(
  "import { useState, useEffect } from 'react';\nimport { useTranslation } from 'react-i18next';\nimport { useStore, triggerHistoryVisible } from '@/store/store';\n" +
  "import { SpritePortrait } from './SpritePortrait';\n" +
  "import { ProPageHeader, Icon, AskMeTab, RoutedMessagesFeed, WorkersTab } from './__stubs';\n" +
  "import { TriggerHistoryTab } from './triggers/TriggerHistoryTab';\n" +
  screenSrc + teamRowsSrc + '\nexport { InboxScreen };',
  SCREEN_STUBS,
  true
).InboxScreen;

function find(node, pred) {
  if (Array.isArray(node)) { for (const n of node) { const f = find(n, pred); if (f) return f; } return null; }
  if (!node || typeof node !== 'object' || !node.props) return null;
  if (pred(node)) return node;
  return find(node.props.children, pred);
}
const ROSTER = [
  { id: 'kevin', name: 'Kevin', character: 'kevin', model: 'opus 5' },
  { id: 'god-mt1', name: 'Michael', character: 'michael', isGod: true },
  { id: 'old', name: 'Toby', character: 'toby', archived: true }
];
function screen(agents = ROSTER) {
  STORE = { agents, restorableAgents: [] };
  const h = statefulHarness();
  const props = { subtitle: '2 waiting', godName: 'Michael', askMeWaitingCount: 2 };
  let tree = h.render(SCREEN, props);
  return {
    get tree() { return tree; },
    html: () => html(tree),
    click(pred) { find(tree, pred).props.onClick(); tree = h.render(SCREEN, props); },
    type(value) { find(tree, (n) => n.props['data-inbox-search']).props.onChange({ target: { value } }); tree = h.render(SCREEN, props); }
  };
}
const teamIds = (out) => [...out.matchAll(/data-inbox-team="([^"]+)"/g)].map((x) => x[1]);

test('InboxScreen (rendered): a search box heads the left column, then FOR YOU, YOUR TEAM (orchestrator first, no archived agent), EVERYONE', () => {
  const s = screen();
  const out = s.html();
  assert.match(out, /<input type="search" data-inbox-search="true"[^>]*placeholder="inboxScreen\.search"[^>]*aria-label="inboxScreen\.search"/);
  const order = [...out.matchAll(/data-inbox-section="([^"]+)"/g)].map((x) => x[1]);
  // t-709 S2: WORKERS is appended LAST (the Slack ephemeral-worker console moved into this page).
  // The first three keep their order — that order is 0.5.2's own and this card must not reshuffle it.
  assert.deepEqual(order, ['forYou', 'team', 'everyone', 'workers']);
  assert.ok(out.indexOf('data-inbox-search') < out.indexOf('data-inbox-section="forYou"'), 'the search box is at the top');
  assert.deepEqual(teamIds(out), ['god-mt1', 'kevin']);
  assert.match(out, /data-inbox-team="god-mt1"[\s\S]*?data-avatar-character="michael"[\s\S]*?>Michael<[\s\S]*?>common\.orchestrator</, "the orchestrator's avatar, name and role");
  assert.match(out, /data-inbox-team="kevin"[\s\S]*?data-avatar-character="kevin"[\s\S]*?>Kevin<[\s\S]*?>opus 5</);
  assert.match(out, /data-stub="AskMeTab"/, 'ASK ME stays the landing queue');
});

test('InboxScreen (rendered): selecting a team row shows THAT agent\'s thread on the right, headed by its name', () => {
  const s = screen();
  s.click((n) => n.props['data-inbox-team'] === 'kevin');
  const out = s.html();
  assert.match(out, /data-stub="Feed" data-agent="kevin" data-query=""/);
  assert.deepEqual(SEEN[SEEN.length - 1].agent, { id: 'kevin', isGod: false, name: 'Kevin' });
  assert.doesNotMatch(out, /data-stub="AskMeTab"/);
  assert.match(out, /data-inbox-active-header[\s\S]*?>Kevin<[\s\S]*?>inboxScreen\.teamSubtitle:\{&quot;name&quot;:&quot;Kevin&quot;\}</);
  assert.match(out, /aria-selected="true" data-inbox-team="kevin"/);
  assert.match(out, /aria-selected="false" data-inbox-tab="ask-me"/, 'the queue row is no longer selected');
  s.click((n) => n.props['data-inbox-team'] === 'god-mt1');
  s.html(); // the stubbed feed records its props when it renders
  assert.deepEqual(SEEN[SEEN.length - 1].agent, { id: 'god-mt1', isGod: true, name: 'Michael' }, 'the orchestrator\'s thread carries isGod (its god alias)');
});

test('InboxScreen (rendered): a search typed from ASK ME moves to the EVERYONE feed it searches; inside a team thread it narrows that thread', () => {
  const s = screen();
  s.type('deploy');
  let out = s.html();
  assert.doesNotMatch(out, /data-stub="AskMeTab"/);
  assert.match(out, /data-stub="Feed" data-agent="" data-query="deploy"/);
  assert.match(out, /aria-selected="true" data-inbox-tab="everyone"/);
  s.click((n) => n.props['data-inbox-team'] === 'kevin');
  assert.match(s.html(), /data-stub="Feed" data-agent="kevin" data-query="deploy"/, 'the query follows into the thread');
  s.click((n) => n.props['data-inbox-tab'] === 'everyone');
  out = s.html();
  assert.match(out, /data-stub="Feed" data-agent="" data-query="deploy"/, 'a queue row clears the team selection');
  assert.match(out, /aria-selected="false" data-inbox-team="kevin"/);
});

test('InboxScreen (rendered): with no live agent there is no YOUR TEAM section at all (never a bare label)', () => {
  const out = screen([{ id: 'old', name: 'Toby', character: 'toby', archived: true }]).html();
  assert.doesNotMatch(out, /data-inbox-section="team"/);
  // t-709 S2: WORKERS is unconditional — unlike YOUR TEAM (empty roster) and OUTSIDE (no source),
  // its row never disappears, because the STOP it carries is the only one a hung Slack worker has.
  assert.deepEqual([...out.matchAll(/data-inbox-section="([^"]+)"/g)].map((x) => x[1]), ['forYou', 'everyone', 'workers']);
});

// ── t-709 S2: the workers console's row, SELECTED ───────────────────────────
// angela's R1 LOW on t-709 S2 was right and I measured it: on this screen the console only mounts once
// its row is selected, and ask-me is selected by default — so a render taken WITHOUT selecting it shows
// no console in either build and cannot tell a working one from a broken one. These two live here, in the
// file that already knows how to click a row, rather than rebuilding that machinery next to the card.

test('t-709 S2 (rendered): clicking the WORKERS row mounts the console behind it', () => {
  const s = screen();
  assert.ok(!s.html().includes('data-stub="WorkersTab"'), 'not mounted while ask-me is the selected row');
  s.click((n) => n.props['data-inbox-tab'] === 'workers');
  const out = s.html();
  assert.ok(out.includes('data-stub="WorkersTab"'), 'the row is not a label with nothing behind it');
  assert.match(out, /aria-selected="true" data-inbox-tab="workers"/, 'and it reads as the selected row');
  assert.match(out, /data-inbox-active-header[\s\S]*?>inboxScreen\.tabs\.workers<[\s\S]*?>inboxScreen\.workersSubtitle</,
    "the right column's header follows it, through i18n keys, never a hardcoded literal");
  assert.ok(!out.includes('data-stub="AskMeTab"'), 'and ASK ME is no longer the mounted queue');
});

test('NEGATIVE CONTROL (t-709 S2): with the row\'s body dropped, selecting it mounts NOTHING — the control now discriminates', () => {
  const broken = src.replace("          {!teamAgent && sub === 'workers' && <WorkersTab />}\n", '');
  assert.notEqual(broken, src, 'sanity: the substitution must find something to change');
  // The SAME slice boundaries the real SCREEN uses ('type InboxSection =' … the RoutedMessagesFeed
  // comment) — a narrower slice would leave INBOX_SECTIONS/INBOX_TABS out and the control would fail
  // with a ReferenceError that has nothing to do with the regression it is meant to catch.
  const screenSrcBroken = (() => {
    const a = broken.indexOf('type InboxSection =');
    const b = broken.indexOf('/** Every hive message this floor has ever routed', a);
    assert.ok(a !== -1 && b > a, 'the InboxScreen slice must still be findable in the mutated source');
    return broken.slice(a, b);
  })();
  const BrokenScreen = compile(
    "import { useState, useEffect } from 'react';\nimport { useTranslation } from 'react-i18next';\nimport { useStore, triggerHistoryVisible } from '@/store/store';\n" +
    "import { SpritePortrait } from './SpritePortrait';\n" +
    "import { ProPageHeader, Icon, AskMeTab, RoutedMessagesFeed, WorkersTab } from './__stubs';\n" +
    "import { TriggerHistoryTab } from './triggers/TriggerHistoryTab';\n" +
    screenSrcBroken + teamRowsSrc + '\nexport { InboxScreen };',
    SCREEN_STUBS, true
  ).InboxScreen;
  STORE = { agents: ROSTER, restorableAgents: [] };
  const h = statefulHarness();
  const props = { subtitle: '2 waiting', godName: 'Michael', askMeWaitingCount: 2 };
  let tree = h.render(BrokenScreen, props);
  find(tree, (n) => n.props['data-inbox-tab'] === 'workers').props.onClick();
  tree = h.render(BrokenScreen, props);
  const out = html(tree);
  assert.match(out, /aria-selected="true" data-inbox-tab="workers"/, 'the row is still there and still selectable');
  assert.ok(!out.includes('data-stub="WorkersTab"'), 'but nothing mounts behind it — which is exactly the regression');
});

// ── i18n ────────────────────────────────────────────────────────────────────
const NEW_KEYS = ['sectionTeam', 'search', 'teamSubtitle', 'teamEmpty', 'searchEmpty'];
for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
  test(`t588t: ${code}.json carries the 5 new inboxScreen words, with their {{name}}/{{query}}`, () => {
    const inbox = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8')).inboxScreen;
    for (const k of NEW_KEYS) assert.ok(typeof inbox[k] === 'string' && inbox[k].trim(), `${code}: inboxScreen.${k}`);
    for (const k of ['teamSubtitle', 'teamEmpty']) assert.match(inbox[k], /\{\{name\}\}/, `${code}: ${k}`);
    assert.match(inbox.searchEmpty, /\{\{query\}\}/, `${code}: searchEmpty`);
    // t-588u (Kelly's nit 2): a narrowed empty state names the window it looked at.
    for (const k of ['teamEmpty', 'searchEmpty']) assert.match(inbox[k], /\{\{n\}\}/, `${code}: ${k} names the window`);
  });
}
test("t588t: es-AR says what Nicolás's screenshot says — 'Tu equipo' and 'Buscar mensajes'", () => {
  const inbox = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/es-AR.json'), 'utf8')).inboxScreen;
  assert.equal(inbox.sectionTeam, 'Tu equipo');
  assert.equal(inbox.search, 'Buscar mensajes');
});
