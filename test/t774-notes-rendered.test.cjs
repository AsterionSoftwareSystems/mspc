'use strict';

/**
 * t-774 — the warnings have to reach the SCREEN.
 *
 * Every fix in this card produces a message, and a message nobody draws is the same
 * silence the card was opened about. Ryan found exactly that in t-771: the failed-revoke
 * note was returned by the hook and rendered by neither surface, so the logic was right
 * and the operator still saw nothing. The pure-function tests in t774-content-loss say
 * the right note is PRODUCED; these say it is drawn.
 *
 * One of the five is not merely unrendered but structurally unreachable, and that is the
 * case worth reading twice. The curated shelf's error line already existed — inside
 * `{curatedSkills.length > 0 && ...}`. A failed READ has zero rows by definition, so the
 * one message the screen could have shown was behind a gate that a failure can never
 * open. Fixing the handler would have changed nothing visible. Only a render can catch a
 * bug of that shape: the string was present in the source the whole time.
 *
 * Harness: the same one as t771-revoke-note-rendered.test.cjs, including the window that
 * is borrowed at CALL time and always given back (a load-time snapshot broke four t546
 * tests in a shared process — t-775).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const COMPONENTS = path.join(ROOT, 'src/renderer/src/components');

const REASON = 'the shipped catalog was refused';
const REPLY_NOTE = 'the reply was refused by main';

/* ───────────────────────────── shared harness ───────────────────────────── */

const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

const WINDOW = {
  cth: {
    hiveInbox: async () => [], hiveSend: async () => ({ ok: false, error: REPLY_NOTE }),
    skillsCuratedSkills: async () => ({ ok: false, error: REASON }),
    skillsSetCuratedEnabled: async () => ({ ok: false, error: REASON }),
    skillsOnDemandApps: async () => ({ ok: true, apps: [] }),
    listSkills: async () => [], skillsCatalog: async () => ({ skills: [] }),
    skillsPerCwd: async () => ({}), openExternal: async () => {}
  }
};

/** Borrowed for the duration of one render and always returned — see t-775. */
function withWindow(fn) {
  const had = 'window' in global;
  const prior = global.window;
  global.window = WINDOW;
  try { return fn(); } finally {
    if (had) global.window = prior; else delete global.window;
  }
}

/**
 * `renderToStaticMarkup` never runs an effect, so the state a failed call would produce
 * is forced through React's own `useState` instead.
 *
 * Two ways to name a state, and the choice matters. `byValue` recognises a state by its
 * INITIAL VALUE, which is stable against reordering; `byIndex` takes the nth `useState`
 * call, which is the only handle when several states start out identical (four empty maps
 * in a row). Every rule counts its hits, and a rule that never fired fails the test —
 * a harness that silently stopped matching would otherwise make a broken component look
 * innocent, which is the failure mode this whole file exists to avoid.
 */
function forcing(rules) {
  const hits = rules.map(() => 0);
  let index = -1;
  const useState = (initial) => {
    index += 1;
    for (let i = 0; i < rules.length; i += 1) {
      const r = rules[i];
      const matched = r.at !== undefined ? r.at === index : r.when(initial);
      if (matched) { hits[i] += 1; return React.useState(r.value); }
    }
    return React.useState(initial);
  };
  const R = Object.assign({}, React, { useState, useLayoutEffect: React.useEffect });
  R.default = R;
  return {
    react: R,
    /** Every rule must have fired at least once, or the probe was not testing what it says. */
    assertAllFired(label) {
      rules.forEach((r, i) => assert.ok(hits[i] > 0,
        `${label}: the harness never forced rule ${i} (${r.name}) — the probe itself is broken`));
    },
    total: () => index + 1
  };
}

const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, disabled: p.disabled }, p.children ?? null);
const i18n = { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) };

function loader(dir, stubs) {
  const cache = {};
  const load = (abs) => {
    if (cache[abs]) return cache[abs];
    const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: abs
    });
    const mod = { exports: {} }; cache[abs] = mod.exports;
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
      if (stubs[r]) return stubs[r];
      if (r.startsWith('./') || r.startsWith('../')) {
        for (const ext of ['.tsx', '.ts']) {
          const p = path.join(path.dirname(abs), r + ext);
          if (fs.existsSync(p)) return load(p);
        }
      }
      if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r + ' from ' + path.basename(abs));
      return require(r);
    });
    cache[abs] = mod.exports; return mod.exports;
  };
  return load(path.join(dir));
}

const render = (el) => withWindow(() => renderToStaticMarkup(React.createElement(React.Fragment, null, el)));

/* ─────────────────── (5) the curated shelf — the structural one ─────────────────── */

function skillsTab(shelf) {
  // The shelf lives in the BROWSE half of the tab, so the mode has to be moved there and
  // the catalog must have arrived (`null` draws a spinner) before any of it is rendered.
  //
  // These are forced by POSITION rather than by initial value: SkillsTab keeps sixteen
  // states and several start `null` or `false`, so a value rule would fire on the wrong
  // one — and quietly. The declaration order is mode(0), query(1), local(2), catalog(3),
  // curatedSkills(4), curatedError(5), curatedReason(6). The total is asserted in the
  // tests, so a state inserted ahead of these breaks the probe loudly instead of moving
  // it silently onto a neighbour.
  const f = forcing([
    { name: 'mode', at: 0, value: 'browse' },
    { name: 'catalog', at: 3, value: [] },
    { name: 'curatedSkills', at: 4, value: shelf.skills },
    { name: 'curatedError', at: 5, value: shelf.failed },
    { name: 'curatedReason', at: 6, value: shelf.reason }
  ]);
  const stubs = {
    react: f.react,
    'react-i18next': i18n,
    '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel({ agents: [] }) : { agents: [] }) },
    '@/design/skin': { useAppSkin: () => 'office' },
    './PixelButton': { PixelButton: passthrough('button') },
    './SpritePortrait': { SpritePortrait: () => null },
    '@shared/agentProvider': loadTs('src/shared/agentProvider.ts'),
    '@shared/skillHolders': loadTs('src/shared/skillHolders.ts'),
    '@shared/officialSkills': loadTs('src/shared/officialSkills.ts'),
    '../../../preload': {}
  };
  const mod = withWindow(() => loader(path.join(COMPONENTS, 'SkillsTab.tsx'), stubs));
  return { mod, f };
}

/** The states this probe aims at, pinned so a reorder cannot move it onto a neighbour. */
const SKILLS_TAB_STATES = 16;

test('t774-5: a curated read that FAILED draws the shelf and the reason, with zero rows', () => {
  const { mod, f } = skillsTab({ skills: [], failed: true, reason: REASON });
  const html = render(React.createElement(mod.SkillsTab, {}));

  f.assertAllFired('failed read');
  assert.equal(f.total(), SKILLS_TAB_STATES, 'SkillsTab still declares the states this probe is positioned against');
  assert.match(html, /data-curated-error/, 'the shelf is drawn even with nothing in it, because there IS something to say');
  assert.ok(html.includes('skillsTab.curatedReadFailed'), 'and it names the READ, not the toggle');
  assert.ok(html.includes(REASON), 'with the reason main actually gave');
});

test('t774-5 (control): a healthy empty shelf stays out of the way', () => {
  // Without this, a component that drew the error unconditionally would pass above — and
  // a build that ships no curated skills would accuse itself of a failure it did not have.
  const { mod, f } = skillsTab({ skills: [], failed: false, reason: '' });
  const html = render(React.createElement(mod.SkillsTab, {}));

  f.assertAllFired('healthy empty shelf');
  assert.equal(f.total(), SKILLS_TAB_STATES);
  assert.doesNotMatch(html, /data-curated-error/, 'nothing failed, so nothing is claimed');
  assert.ok(!html.includes('skillsTab.curatedSkills"') && !html.includes('skillsTab.curatedReadFailed'),
    'and no empty shelf is drawn for its own sake');
});

test('t774-5: THE OLD GATE — `length > 0` cannot draw this, which is why it was silent', () => {
  // The counterfactual (Kelly's method, t-775): proving the new gate works does not prove
  // the old one was wrong. So measure the OLD condition against the NEW case. This is the
  // whole defect in one line — the error line existed and lived behind a gate that a
  // failed read, having zero rows by definition, can never open.
  const { shelfVisible } = loadTs('src/renderer/src/components/curatedShelf.ts');
  const failedRead = { skills: [], failed: true, reason: REASON };

  const oldGate = failedRead.skills.length > 0;
  assert.equal(oldGate, false, 'the old gate is shut on exactly the case that needs it');
  assert.equal(shelfVisible(failedRead), true, 'and the new one is open');
  // …while both still agree on the case that was never broken.
  assert.equal(shelfVisible({ skills: [], failed: false, reason: '' }), false);
});

/* ─────────────────────────── (1) the thread reply note ─────────────────────────── */

const THREAD = {
  id: 'm1', conversation: 'conv-7', from: 'god', to: 'stanley', act: 'request',
  subject: 'a question', body: 'well?', created_at: '2026-09-21T10:00:00Z'
};

function threadsPanel(notes) {
  // ThreadsPanel declares five states and four of them start as the same empty map
  // (openThreads, expanded, drafts, replyNotes), so the notes can only be named by
  // POSITION: messages(0), openThreads(1), expanded(2), drafts(3), replyNotes(4). The
  // total is asserted below, so inserting a state ahead of them breaks the probe loudly
  // rather than quietly forcing the wrong one.
  const f = forcing([
    { name: 'messages', at: 0, value: [THREAD] },
    { name: 'drafts', at: 3, value: { 'conv-7': 'the words already typed' } },
    { name: 'replyNotes', at: 4, value: notes }
  ]);
  const stubs = {
    react: f.react,
    'react-i18next': i18n,
    '@/hooks/whenVisible': { whenVisible: (fn) => fn },
    '@/i18n/useDirection': { useRtl: () => false },
    './PixelPanel': { PixelPanel: (p) => React.createElement('section', null, p.children) },
    './PixelButton': { PixelButton: passthrough('button') }
  };
  const mod = withWindow(() => loader(path.join(COMPONENTS, 'ThreadsPanel.tsx'), stubs));
  return { mod, f };
}

test('t774-1: a refused reply says so, next to the box that still holds the text', () => {
  const { mod, f } = threadsPanel({ 'conv-7': REPLY_NOTE });
  const html = render(React.createElement(mod.ThreadsPanel, { agentId: 'stanley' }));

  f.assertAllFired('refused reply');
  assert.equal(f.total(), 5, 'ThreadsPanel still declares the five states this probe is aimed at');
  assert.ok(html.includes('a question'.toUpperCase()), 'the probe reached a real thread, not the empty state');
  assert.match(html, /data-thread-reply-note/, 'the note has a place in the markup');
  assert.ok(html.includes(REPLY_NOTE), 'and the user can read why the reply is still sitting there');
  assert.ok(html.includes('the words already typed'),
    'the draft is still in the box — the note is beside the text, not instead of it');
});

test('t774-1 (control): with nothing failed, no warning is drawn', () => {
  // Without this, a panel that drew the box unconditionally would pass above.
  const { mod, f } = threadsPanel({});
  const html = render(React.createElement(mod.ThreadsPanel, { agentId: 'stanley' }));
  f.assertAllFired('quiet control');
  assert.ok(html.includes('a question'.toUpperCase()), 'the same thread is on screen');
  assert.doesNotMatch(html, /data-thread-reply-note/, 'and nothing claims a failure that did not happen');
});

/* ──────────────── (3) and (4): the same note on BOTH skins ──────────────── */

const TRIGGERS = path.join(COMPONENTS, 'triggers');
const SCHED_NOTE = 'the schedule could not be saved: EACCES';
const CTX_NOTE = 'the cadence could not be saved: EACCES';
const CTX = {
  compact: { enabled: true, everyMs: 2_400_000, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7_200_000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' }
};
/** The one state each trigger hook keeps for how the last write ended up. */
const isSaveStatus = (v) => !!v && typeof v === 'object' && 'status' in v && 'reason' in v;
const MISSION = { id: 'ops-standup', label: 'Hourly ops standup', to: 'god', body: '', intervalMs: 3_600_000, enabled: true };

const ORG = { enabled: false, apiKey: '', mode: 'strict' };
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }], webhookTriggers: [], orgTrigger: ORG,
  setWebhookTriggers() {}, setOrgTrigger() {} };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const triggerStubs = (react) => ({
  react,
  'react-i18next': i18n,
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/design/skin': { useAppSkin: () => 'professional' },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', null, p.title, p.children) },
  '../PixelButton': { PixelButton: passthrough('button') },
  '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  './api': {
    getContextTrigger: async () => CTX, setContextTrigger: async () => ({ ok: true, config: CTX }),
    listWebhooks: async () => [], saveWebhooks: async (l) => l, deleteWebhook: async () => ({ ok: true, list: [] }),
    webhooksStatus: async () => ({ running: false, endpoints: [] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }),
    getOrgTrigger: async () => ORG, setOrgTrigger() {}
  },
  '@shared/triggers': loadTs('src/shared/triggers.ts'),
  '@shared/weeklySchedule': loadTs('src/shared/weeklySchedule.ts')
});

test('t774-3: the OFFICE schedules panel draws the failed-save warning', () => {
  // The rows have already snapped back to what is armed; this is the line that says why.
  const f = forcing([
    { name: 'missions', when: (v) => Array.isArray(v) && v.length === 0, value: [MISSION] },
    { name: 'save', when: isSaveStatus, value: { status: 'failed', reason: SCHED_NOTE } }
  ]);
  const { SchedulesSection } = withWindow(() => loader(path.join(TRIGGERS, 'SchedulesSection.tsx'), triggerStubs(f.react)));
  const html = render(React.createElement(SchedulesSection, {}));

  f.assertAllFired('office schedules');
  assert.match(html, /data-missions-save-note/);
  assert.ok(html.includes(SCHED_NOTE), 'with the reason main gave, not a generic apology');
  assert.ok(html.includes('schedulesSection.saveFailed'), 'and copy that says what is at stake');
});

test('t774-4: the OFFICE context panel draws its own', () => {
  const f = forcing([
    { name: 'cfg', when: (v) => v === null, value: CTX },
    { name: 'save', when: isSaveStatus, value: { status: 'failed', reason: CTX_NOTE } }
  ]);
  const { ContextSection } = withWindow(() => loader(path.join(TRIGGERS, 'ContextSection.tsx'), triggerStubs(f.react)));
  const html = render(React.createElement(ContextSection, {}));

  f.assertAllFired('office context');
  assert.match(html, /data-context-save-note/);
  assert.ok(html.includes(CTX_NOTE));
});

test('t774: the PRO surface draws BOTH — the half that went unseen in t-771', () => {
  // `useMissions` and `useContextTriggerConfig` are shared between the skins (t-546), so a
  // note only one skin rendered would simply not exist for half the users. That is exactly
  // how the failed-revoke warning above it went unseen until Ryan looked. The hooks are
  // stubbed here rather than forced, because what is under test is whether THIS component
  // draws what the hooks hand it.
  const sched = loadTs('src/shared/weeklySchedule.ts');
  const stubs = triggerStubs(React);
  const real = withWindow(() => loader(path.join(TRIGGERS, 'SchedulesSection.tsx'), triggerStubs(React)));
  const realCtx = withWindow(() => loader(path.join(TRIGGERS, 'ContextSection.tsx'), triggerStubs(React)));
  stubs['./SchedulesSection'] = {
    ...real,
    useMissions: () => ({ missions: [MISSION], persist() {}, patch() {}, remove() {}, save: { status: 'failed', reason: SCHED_NOTE } })
  };
  stubs['./ContextSection'] = {
    ...realCtx,
    useContextTriggerConfig: () => ({ cfg: CTX, patch() {}, save: { status: 'failed', reason: CTX_NOTE } })
  };
  const { AutomationsScreen } = withWindow(() => loader(path.join(TRIGGERS, 'AutomationsScreen.tsx'), stubs));
  const html = render(React.createElement(AutomationsScreen, {}));

  assert.match(html, /data-missions-save-note/, 'the Pro surface draws the schedule warning');
  assert.match(html, /data-context-save-note/, 'and the cadence warning');
  assert.ok(html.includes(SCHED_NOTE) && html.includes(CTX_NOTE), 'both with their reasons');
  void sched;
});

test('t774 (control): with both hooks quiet, the Pro surface shows neither', () => {
  const stubs = triggerStubs(React);
  const real = withWindow(() => loader(path.join(TRIGGERS, 'SchedulesSection.tsx'), triggerStubs(React)));
  const realCtx = withWindow(() => loader(path.join(TRIGGERS, 'ContextSection.tsx'), triggerStubs(React)));
  stubs['./SchedulesSection'] = { ...real, useMissions: () => ({ missions: [MISSION], persist() {}, patch() {}, remove() {}, save: { status: 'ok', reason: '' } }) };
  stubs['./ContextSection'] = { ...realCtx, useContextTriggerConfig: () => ({ cfg: CTX, patch() {}, save: { status: 'ok', reason: '' } }) };
  const { AutomationsScreen } = withWindow(() => loader(path.join(TRIGGERS, 'AutomationsScreen.tsx'), stubs));
  const html = render(React.createElement(AutomationsScreen, {}));

  assert.doesNotMatch(html, /data-missions-save-note/);
  assert.doesNotMatch(html, /data-context-save-note/);
});

/* ─────── (2) the answer that landed while nobody was told ─────── */

const STRANDED = {
  id: 't-901', title: 'Approve the vendor account',
  question: 'Which plan should we buy?', answer: 'The annual one, on the team card.',
  reason: 'god inbox is full'
};

test('t774-2: an answer the god was never told about is VISIBLE, with a retry', () => {
  // The hard part of this one: the card is answered, so it leaves the ASK ME board on the
  // next poll. If the warning lived inside the card, the single state where work is
  // silently stuck forever would be the one state with nothing on screen at all. So it is
  // drawn above the board, and it outlives the card it came from — this render has NO
  // waiting tasks, which is precisely the situation it has to survive.
  // Ryan H3: the notice comes from the STORE now, so the probe seeds it there — which is
  // the point of the fix, and means nothing has to be forced into the component at all.
  const f = forcing([]);
  const store = {
    agents: [], restorableAgents: [], answerDrafts: {},
    pendingAnswerNotices: { [STRANDED.id]: STRANDED },
    rememberAnswerNotice() {}, forgetAnswerNotice() {},
    setAnswerDraft() {}, openTaskDetail() {}
  };
  const stubs = {
    react: f.react,
    'react-i18next': i18n,
    '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel(store) : store) },
    '@/i18n/useDirection': { useRtl: () => false },
    '@/markdown/MarkdownPreview': { MarkdownPreview: (p) => React.createElement('div', null, p.source ?? p.children ?? null) },
    './PixelButton': { PixelButton: passthrough('button') },
    './PixelBadge': { PixelBadge: passthrough('span') },
    './TasksKanban': {
      useLedgerTasks: () => [[], () => {}],
      openQuestion: () => null,
      waitsOnHuman: () => false
    },
    './askMeOrder': loadTs('src/renderer/src/components/askMeOrder.ts'),
    '@shared/imeGuard': loadTs('src/shared/imeGuard.ts')
  };
  const { AskMeTab } = withWindow(() => loader(path.join(COMPONENTS, 'AskMeTab.tsx'), stubs));
  const html = render(React.createElement(AskMeTab, {}));

  f.assertAllFired('stranded answer');
  assert.match(html, /data-askme-stranded/, 'the warning survives the card that produced it');
  assert.ok(html.includes(STRANDED.answer), 'the answer itself is shown — it is not lost, it is unannounced');
  assert.ok(html.includes(STRANDED.reason), 'with the reason the notice did not go');
  assert.ok(html.includes('askMe.retryNotify'), 'and a way to send the notice again');
  assert.ok(!html.includes('askMe.emptyTitle'),
    '"nothing needs you" next to a stuck task would be the same lie in a quieter voice');
});

test('t774-2 (control): with nothing stranded, the board says it is empty and shows no banner', () => {
  const store = { agents: [], restorableAgents: [], answerDrafts: {}, pendingAnswerNotices: {},
    rememberAnswerNotice() {}, forgetAnswerNotice() {}, setAnswerDraft() {}, openTaskDetail() {} };
  const stubs = {
    react: React,
    'react-i18next': i18n,
    '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel(store) : store) },
    '@/i18n/useDirection': { useRtl: () => false },
    '@/markdown/MarkdownPreview': { MarkdownPreview: () => null },
    './PixelButton': { PixelButton: passthrough('button') },
    './PixelBadge': { PixelBadge: passthrough('span') },
    './TasksKanban': { useLedgerTasks: () => [[], () => {}], openQuestion: () => null, waitsOnHuman: () => false },
    './askMeOrder': loadTs('src/renderer/src/components/askMeOrder.ts'),
    '@shared/imeGuard': loadTs('src/shared/imeGuard.ts')
  };
  const { AskMeTab } = withWindow(() => loader(path.join(COMPONENTS, 'AskMeTab.tsx'), stubs));
  const html = render(React.createElement(AskMeTab, {}));

  assert.doesNotMatch(html, /data-askme-stranded/);
  assert.ok(html.includes('askMe.emptyTitle'), 'and the ordinary empty state is back');
});
