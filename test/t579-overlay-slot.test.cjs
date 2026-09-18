'use strict';

/**
 * t-579 (0.5.2 parity, Jim's row G6 — see research/munder-difflin/t368-ui-pro-052-jim.md
 * §"Arquitectura de overlays de la app" and t577-gaps-vs-052-jim.md row G6): under Pro,
 * at most one overlay shows at a time (a full modal OR the toast corner — a modal takes
 * the whole slot), and the toast corner is a single ordered column instead of each toast
 * self-positioning independently. Today CompletionToast (z:9999) and UpdateToast (z:400)
 * both anchor at the identical right:16/bottom:16 and can draw on top of each other; and
 * `onCloseRequested` (main asking to quit) can fire while Settings or Add-agent is already
 * open, with nothing arbitrating between them — so under Office all three genuinely can
 * pile up on screen together. Office keeps every one of those behaviors byte-identical;
 * only the Pro branch changes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function load(file, stubs = {}) {
  const out = ts.transpileModule(read(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(
    mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
}

const { computeOverlaySlot, AppOverlaySlot } = load('src/renderer/src/components/AppOverlaySlot.tsx');

// ─── computeOverlaySlot: the modal queue, pure ──────────────────────────────

test('computeOverlaySlot: the highest-priority REQUESTED candidate wins; the rest are queued, not dropped', () => {
  const quit = { id: 'quit', priority: 3, node: 'Q' };
  const addAgent = { id: 'addAgent', priority: 2, node: 'A' };
  const settings = { id: 'settings', priority: 1, node: 'S' };

  assert.deepEqual(computeOverlaySlot([settings, quit]), { shownId: 'quit', queuedIds: ['settings'] });
  assert.deepEqual(computeOverlaySlot([addAgent, settings]), { shownId: 'addAgent', queuedIds: ['settings'] });
  assert.deepEqual(
    computeOverlaySlot([quit, addAgent, settings]),
    { shownId: 'quit', queuedIds: ['addAgent', 'settings'] }
  );
  // Only one requesting: it shows, nothing is queued.
  assert.deepEqual(computeOverlaySlot([settings]), { shownId: 'settings', queuedIds: [] });
  // Nothing requesting: nothing shown.
  assert.deepEqual(computeOverlaySlot([]), { shownId: null, queuedIds: [] });
});

test('computeOverlaySlot: a priority tie goes to whichever was requested first (array order)', () => {
  const a = { id: 'a', priority: 1 };
  const b = { id: 'b', priority: 1 };
  assert.equal(computeOverlaySlot([a, b]).shownId, 'a');
  assert.equal(computeOverlaySlot([b, a]).shownId, 'b');
});

test('CONTROL: this suite would actually catch a regression to "last request wins" / plain FIFO', () => {
  // The 3-candidate case above only proves the priority rule if a plausible wrong
  // implementation gives a DIFFERENT answer — otherwise the assertion could pass by
  // coincidence. It does: "last pushed" is 'settings' (priority 1), not 'quit'.
  const candidates = [
    { id: 'quit', priority: 3 }, { id: 'addAgent', priority: 2 }, { id: 'settings', priority: 1 }
  ];
  const lastWins = candidates[candidates.length - 1].id;
  const real = computeOverlaySlot(candidates).shownId;
  assert.equal(real, 'quit');
  assert.notEqual(lastWins, real, 'the control is void if "last wins" happens to equal the real answer');
});

// ─── AppOverlaySlot: modal vs. transient column, actually rendered ─────────

test('AppOverlaySlot: a modal takes the WHOLE slot — the toast column does not mount alongside it', () => {
  const html = renderToStaticMarkup(React.createElement(AppOverlaySlot, {
    modal: React.createElement('div', { 'data-testid': 'modal' }, 'MODAL'),
    transients: [React.createElement('div', { key: 't', 'data-testid': 'toast' }, 'TOAST')]
  }));
  assert.match(html, /class="cth-app-overlay"/);
  assert.match(html, /data-testid="modal"/);
  assert.ok(!html.includes('data-testid="toast"'), 'a queued toast must not render while a modal owns the slot');
  assert.ok(!html.includes('cth-app-overlay-transients'), 'the transients column itself must not mount while a modal owns the slot');
});

test('AppOverlaySlot: with no modal, transients render inside the ordered column IN THE GIVEN ORDER', () => {
  const html = renderToStaticMarkup(React.createElement(AppOverlaySlot, {
    transients: [
      React.createElement('span', { key: 'completion' }, 'COMPLETION'),
      React.createElement('span', { key: 'update' }, 'UPDATE')
    ]
  }));
  assert.match(html, /cth-app-overlay-transients/);
  const iCompletion = html.indexOf('COMPLETION');
  const iUpdate = html.indexOf('UPDATE');
  assert.ok(
    iCompletion > -1 && iUpdate > -1 && iCompletion < iUpdate,
    'array order (most-urgent-first) must survive into the markup — CSS column-reverse is what then ' +
    'puts index 0 nearest the corner; reversing the array here would put UPDATE nearest instead'
  );
});

test('CONTROL: the order assertion above is not vacuous — swapping the array flips which index is first', () => {
  const swapped = renderToStaticMarkup(React.createElement(AppOverlaySlot, {
    transients: [
      React.createElement('span', { key: 'update' }, 'UPDATE'),
      React.createElement('span', { key: 'completion' }, 'COMPLETION')
    ]
  }));
  assert.ok(swapped.indexOf('UPDATE') < swapped.indexOf('COMPLETION'));
});

test('AppOverlaySlot: falsy transients are dropped; nothing renders at all when fully idle', () => {
  assert.equal(renderToStaticMarkup(React.createElement(AppOverlaySlot, {})).length, 0);
  const html = renderToStaticMarkup(React.createElement(AppOverlaySlot, {
    transients: [null, React.createElement('span', { key: 'x' }, 'X'), false]
  }));
  assert.match(html, /^<div class="cth-app-overlay">/);
  assert.equal((html.match(/<span/g) || []).length, 1);
});

// ─── CSS: exact 0.5.2 geometry parity ───────────────────────────────────────

const GLOBAL_CSS = read('src/renderer/src/design/global.css');

test('global.css: the overlay slot and transient column match 0.5.2\'s own measured numbers (t-368)', () => {
  assert.match(
    GLOBAL_CSS,
    /\.cth-app-overlay\s*\{\s*position:\s*fixed;\s*inset:\s*0;\s*z-index:\s*900;\s*pointer-events:\s*none;\s*\}/,
    'slot: fixed, inset 0, z-index 900, pointer-events none — 0.5.2\'s own cth-app-overlay'
  );
  const transientsBlock = GLOBAL_CSS.match(/\.cth-app-overlay-transients\s*\{([^}]*)\}/);
  assert.ok(transientsBlock, '.cth-app-overlay-transients must exist');
  const body = transientsBlock[1];
  assert.match(body, /right:\s*16px/);
  assert.match(body, /bottom:\s*16px/);
  assert.match(body, /flex-direction:\s*column-reverse/);
  assert.match(body, /gap:\s*10px/);
});

// ─── App.tsx wiring: Pro routes through the slot, Office is untouched ──────

const APP = read('src/renderer/src/App.tsx');

test('App.tsx: Pro builds the modal queue with quit > addAgent > settings (today\'s implicit z-index intent, now enforced)', () => {
  assert.match(APP, /id:\s*'quit',\s*priority:\s*3/);
  assert.match(APP, /id:\s*'addAgent',\s*priority:\s*2/);
  assert.match(APP, /id:\s*'settings',\s*priority:\s*1/);
  assert.match(APP, /computeOverlaySlot\(candidates\)/);
  assert.match(APP, /<AppOverlaySlot\s+modal=\{shownModal\}/);
});

test('App.tsx: Pro lists CompletionToast before UpdateToast in the transient column (completion is more urgent)', () => {
  // t-730 widened this gate from the SKIN to `proView` (the view AND the skin).
  // Nothing here changes meaning: Pro still routes through the slot and Office
  // still does not. What the old literal could not express is the window where
  // the two disagree — the skin catches up with the view an effect late — and in
  // that window dialogs were mounting through the Office branch while the shell
  // was already Pro. The locator follows the predicate; the assertions below are
  // the t-579 ones, untouched.
  const i = APP.indexOf('proView ? (() => {');
  assert.ok(i > -1, 'the Pro overlay-slot branch must exist');
  const iCompletion = APP.indexOf('<CompletionToast key="completion" slotted />', i);
  const iUpdate = APP.indexOf('<UpdateToast key="update" slotted />', i);
  assert.ok(iCompletion > -1 && iUpdate > -1 && iCompletion < iUpdate);
});

test('App.tsx: Office still mounts all three modals AND both toasts independently, unconditionally — unchanged', () => {
  // t-730: same widening as the modal gate above — `!proView` is `skin !== 'professional'`
  // OR the view is Chill. Office keeps both toasts; what changed is that the Pro half and
  // the Office half can no longer both be false at once.
  const officeToasts = APP.match(/!proView && \(([\s\S]*?)\)\}/);
  assert.ok(officeToasts, 'the Office-only toast branch must exist');
  assert.match(officeToasts[1], /<CompletionToast \/>/);
  assert.match(officeToasts[1], /<UpdateToast \/>/);

  const officeModals = APP.slice(APP.indexOf(') : (', APP.indexOf('computeOverlaySlot')));
  assert.match(officeModals, /\{addAgentOpen && \(/);
  assert.match(officeModals, /\{settingsOpen && \(/);
  assert.match(officeModals, /\{quitWarn && \(/);
  // None of the three is gated on the others under Office — each own boolean, independent.
  assert.ok(!/addAgentOpen && settingsOpen/.test(officeModals));
  assert.ok(!/quitWarn && \(closing \|\| settingsOpen/.test(officeModals));
});

// ─── UpdateToast / CompletionToast: `slotted` hands positioning to the parent ──

const UPDATE_TOAST = read('src/renderer/src/components/UpdateToast.tsx');
const COMPLETION_TOAST = read('src/renderer/src/realtime/CompletionToast.tsx');

test('UpdateToast: `slotted` drops its own fixed position/z-index; unslotted (Office\'s default) keeps them', () => {
  assert.match(UPDATE_TOAST, /slotted\s*=\s*false/);
  assert.match(UPDATE_TOAST, /\.\.\.\(slotted \? \{\} : \{ position: 'fixed', right: 16, bottom: 16, zIndex: 400 \}\)/);
});

test('CompletionToast: `slotted` drops its own fixed position/z-index; unslotted (Office\'s default) keeps them', () => {
  assert.match(COMPLETION_TOAST, /slotted\s*=\s*false/);
  assert.match(COMPLETION_TOAST, /\.\.\.\(slotted \? \{\} : \{ position: 'fixed', right: 16, bottom: 16, zIndex: 9999 \}\)/);
});
