'use strict';

/**
 * t-899 — the wiring between a FAILED connection and the sentence the operator reads.
 *
 * Jim's first two findings on t-889, both correct: `t889-pair-address` pins the pure decisions
 * (`pairFailureKind`, `pairAddressErrorKey`) and `t889-discovery-empty-state` pins that the form
 * renders — but NOTHING pinned that the component actually feeds one into the other. Measured by
 * him: mapping every failure to `pairAddressFailed` passed 30/30, and so did swallowing the
 * bridge's own rejection. Four classified sentences and a mutant could collapse all of them into
 * one without reddening anything.
 *
 * The reason the gap survived is that both existing files use `renderToStaticMarkup`, which cannot
 * click. This file drives the real component with the t-774 hooks runtime: it types an address,
 * presses the button a person would press, and reads what appears. `window.cth.teamsPair` is the
 * seam — the same one main answers on.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { teamsSidebarSectionStubs } = require('./teamsSidebarSectionStubs.cjs');

const ROOT = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/TeamsSidebarSection.tsx';
const EN = require('../src/renderer/src/i18n/locales/en.json');

function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

/** The t-774 R2 runtime, trimmed to what this file drives. */
function mountRuntime(fn) {
  const cells = []; let cursor = 0; let result; let depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory, deps) {
      const i = cursor++; const prev = cells[i];
      if (prev && prev.deps && deps && prev.deps.length === deps.length
          && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.v;
      const v = factory(); cells[i] = { v, deps }; return v;
    },
    useCallback: (cb) => cb,
    useEffect(effect, deps) {
      const i = cursor++; const prev = cells[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (!changed) { cells[i] = prev; return; }
      if (prev && prev.cleanup) prev.cleanup();
      const cleanup = effect();
      cells[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
    },
    createElement: React.createElement, Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; result = fn(react); } finally { depth -= 1; } }
  run();
  return { get: () => result, rerender: run };
}

let snapshot = null;
/** t-922: the element factory the last `loadComponent` actually handed the component, so K1 can
 *  measure THIS file's table rather than a copy of it written next to the assertion. */
let lastRuntime = null;
const loadComponentRuntime = () => {
  assert.ok(lastRuntime, 'precondition: a component was loaded, so there is a runtime to check');
  return lastRuntime;
};
function loadComponent(react) {
  const file = path.join(ROOT, FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  // t-900: the table is DERIVED from the component's own imports; only the modules whose BEHAVIOUR
  // this file controls are listed. Measured why this matters, and it is not tidiness: with a
  // hand-written table this file was green alone and RED merged with t-890, whose new
  // `@/teams/linkState` import it could not see — `unstubbed import`, four cases at once, on a
  // tree neither card produces by itself. Deriving it means a new import needs no edit here.
  const STUBS = {
    ...teamsSidebarSectionStubs({
      'react-i18next': { useTranslation: () => ({ t: translate }) },
      '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) }
    }),
    // NOT part of the derived table, and the helper is right to refuse them: the component does not
    // import either one. `react` is this file's own hooks runtime, and `react/jsx-runtime` is
    // injected by the JSX transform rather than written in the source. Merged on top, so the
    // derivation still owns every specifier the component actually names.
    react,
    // t-922: React's OWN jsx runtime, never a hand-rolled `jsx: createElement`. The automatic JSX
    // transform passes the key as the THIRD argument (`jsx(type, props, key)`) and createElement
    // reads that position as children — so a hand-rolled alias replaces every keyed subtree with
    // the key string. Measured: a peer row rendered as the literal "peer-1" and the controls inside
    // it did not exist for this harness. The hooks still come from the shim above; only element
    // creation is real, which is the half that has no hooks in it.
    'react/jsx-runtime': require('react/jsx-runtime')
  };
  lastRuntime = STUBS['react/jsx-runtime'];
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.TeamsSidebarSection;
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (!node || typeof node !== 'object') return;
  visit(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, visit);
}
const findAll = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; };
const marker = (tree, attr) => findAll(tree, (n) => n.props && attr in n.props)[0];

/** The boxes INSIDE the pair-by-address block. Searching the whole tree for `input` found a
 *  different control that the sidebar renders above this form, so the first "host box" was not one
 *  — the click then refused with "type an address" and the test measured nothing. Scope first. */
function addressInputs(handle) {
  const form = marker(handle.get(), 'data-teams-pair-address');
  assert.ok(form, 'precondition: the pair-by-address form is on screen');
  const inputs = findAll(form, (n) => n.type === 'input');
  assert.equal(inputs.length, 2, 'precondition: exactly the host and port boxes');
  return inputs;
}

/** Type an address and press the button a person would press. */
async function pairByAddress(handle, { host, port = '' }) {
  addressInputs(handle)[0].props.onChange({ target: { value: host } });
  if (port !== '') addressInputs(handle)[1].props.onChange({ target: { value: port } });
  const submit = marker(handle.get(), 'data-teams-pair-address-submit');
  assert.ok(submit, 'precondition: the submit button is rendered');
  assert.equal(submit.props.disabled, false, 'and a person could actually press it');
  await submit.props.onClick();
  handle.rerender();
}
const errorText = (handle) => {
  const node = marker(handle.get(), 'data-teams-pair-address-error');
  return node ? node.props.children : null;
};

/** No candidates, so the manual form is offered — the state this whole path lives in. */
const SNAP = { enabled: true, self: { team_id: 't-self', codename: 'blue-otter', fingerprint: 'AA' },
  discovery: { on: true, port: 53318, interfaces: [] } };

function mountSidebar(teamsPair) {
  snapshot = SNAP;
  global.window = { cth: { teamsPair } };
  let Component;
  const handle = mountRuntime((react) => {
    if (!Component) Component = loadComponent(react);
    return Component();
  });
  return handle;
}

test.afterEach(() => { delete global.window; });

/**
 * Jim's finding 1: the classification has to REACH the screen. One case per errno family, because
 * a single case cannot tell "it classified" from "it always says this one".
 */
for (const [errno, key] of [
  ['ECONNREFUSED connect 192.0.2.5:53318', 'teams.pairAddressRefused'],
  ['ETIMEDOUT', 'teams.pairAddressTimeout'],
  ['EHOSTUNREACH', 'teams.pairAddressUnreachable']
]) {
  test(`t-899 (C${['refused', 'timeout', 'unreachable'].findIndex((k) => key.toLowerCase().includes(k)) + 1}) a ${errno.split(' ')[0]} reaches the screen as its OWN sentence`, async () => {
    const handle = mountSidebar(async () => ({ ok: false, error: errno }));
    await pairByAddress(handle, { host: '192.0.2.5' });
    const shown = errorText(handle);
    assert.ok(shown, 'the failure is not silent');
    assert.equal(shown, translate(key, { target: '192.0.2.5:53318', error: errno }),
      'the sentence is the one the classification chose, not a generic fallback');
  });
}

/**
 * Rewritten after it failed to earn its keep: the first version only asserted the four sentences
 * were DISTINCT, and that survived mapping every failure to `pairAddressFailed` — because the
 * interpolated errno still differs, so four identical templates render four different strings.
 * A case that appears to catch a collapse and does not is worse than no case. It now compares
 * against the four EXPECTED templates, which is the thing that actually breaks when they collapse.
 */
test('t-899 (C4) all four failure families land on their OWN template, not one shared one', async () => {
  const cases = [
    ['ECONNREFUSED', 'teams.pairAddressRefused'],
    ['ETIMEDOUT', 'teams.pairAddressTimeout'],
    ['EHOSTUNREACH', 'teams.pairAddressUnreachable'],
    ['something else entirely', 'teams.pairAddressFailed']
  ];
  for (const [errno, key] of cases) {
    const handle = mountSidebar(async () => ({ ok: false, error: errno }));
    await pairByAddress(handle, { host: '192.0.2.5' });
    assert.equal(errorText(handle), translate(key, { target: '192.0.2.5:53318', error: errno }),
      `${errno} must render ${key}`);
  }
  assert.equal(new Set(cases.map(([, k]) => k)).size, 4, 'and the four keys really are four');
});

/** Jim's finding 2: the bridge's own rejection. `teamsPair` resolving {ok:false} is the common
 *  path; a THROW is the one the catch exists for, and nothing reached it before. */
test('t-899 (C5) a bridge that THROWS is reported, not swallowed', async () => {
  const handle = mountSidebar(async () => { throw new Error('bridge offline'); });
  await pairByAddress(handle, { host: '192.0.2.5' });
  assert.equal(errorText(handle), translate('teams.pairAddressFailed', { error: 'bridge offline' }));
});

test('t-899 (C6) a rejection with a non-Error value still says something', async () => {
  const handle = mountSidebar(async () => { throw 'plain string'; });
  await pairByAddress(handle, { host: '192.0.2.5' });
  assert.equal(errorText(handle), translate('teams.pairAddressFailed', { error: 'plain string' }));
});

test('t-899 (C7) a SUCCESS clears the boxes and shows no error', async () => {
  const handle = mountSidebar(async () => ({ ok: true }));
  await pairByAddress(handle, { host: '192.0.2.5' });
  assert.equal(errorText(handle), null, 'nothing failed, so nothing is reported');
  assert.equal(addressInputs(handle)[0].props.value, '',
    'and the host box is emptied, so a second pairing does not re-send the first address');
});

test('t-899 (C8) a validation refusal never reaches the bridge at all', async () => {
  let called = 0;
  const handle = mountSidebar(async () => { called += 1; return { ok: true }; });
  await pairByAddress(handle, { host: '192.0.2.5', port: 'not-a-port' });
  assert.equal(called, 0, 'a refused parse must not open a socket');
  assert.equal(errorText(handle), translate('teams.pairAddressPortInvalid'));
});

/** t-899 (Jim's finding 3): the bracketed IPv6 form, end to end through the component. */
test('t-899 (C9) a bracketed IPv6 address reaches the bridge peeled, with its port', async () => {
  const seen = [];
  const handle = mountSidebar(async (target) => { seen.push(target); return { ok: true }; });
  await pairByAddress(handle, { host: '[fe80::1]:53319' });
  assert.deepEqual(seen, [{ host: 'fe80::1', port: 53319 }],
    'brackets are notation, not part of the host — main gets the address it can connect to');
});

test('t-899 (C10) a bracketed IPv6 address keeps its zone index, which link-local NEEDS', async () => {
  const seen = [];
  const handle = mountSidebar(async (target) => { seen.push(target); return { ok: true }; });
  await pairByAddress(handle, { host: '[fe80::1%eth0]' });
  assert.deepEqual(seen, [{ host: 'fe80::1%eth0', port: 53318 }],
    'the zone rides inside the host, and the port falls back to the announced one');
});

/**
 * t-922 — the harness's own floor, added after Ryan measured what it had been hiding.
 *
 * This file used to alias `jsx`/`jsxs` to `React.createElement`. The automatic JSX transform calls
 * `jsx(type, props, key)` and `createElement(type, config, children)` reads that third position as
 * children — so EVERY keyed subtree rendered as the key string and the controls inside it did not
 * exist here. Nothing was red: the pair-by-address form this file drives has no keys in it, so the
 * defect waited for the first case that needed one. It cost t-895 its first attempt, where a button
 * that renders fine "could not be found".
 *
 * Both cases below are about the harness rather than the component, and that is deliberate: a
 * harness that silently eats part of the tree is a source of false green for every case in the
 * file, present and future.
 */
test('t-922 (K1) the element factory this file hands the component keeps keyed CHILDREN', () => {
  const { jsx, jsxs } = loadComponentRuntime();
  for (const [name, factory] of [['jsx', jsx], ['jsxs', jsxs]]) {
    const child = factory('button', { children: 'press me' });
    const row = factory('div', { children: child }, 'peer-1');
    assert.equal(row.key, 'peer-1', `${name}: the third argument is the KEY`);
    assert.equal(row.props.children, child,
      `${name}: and the children survive it — a hand-rolled alias replaces them with "peer-1"`);
  }
});

test('t-922 (K2) so a control inside a KEYED peer row is actually reachable from here', () => {
  // The shape that was invisible: the peer list is `peers.map(...)`, so every row carries a key.
  snapshot = { ...SNAP, peers: [{ team_id: 'peer-1', host_name: 'winbox', fingerprint: 'BB', role: 'normal',
    codename: 'Graceful Chili', last_seen: Date.now(), orchestrationConsent: true }] };
  global.window = { cth: { teamsPair: async () => ({ ok: true }) } };
  let Component;
  const handle = mountRuntime((react) => {
    if (!Component) Component = loadComponent(react);
    return Component();
  });
  const rows = findAll(handle.get(), (n) => n.key === 'peer-1');
  assert.equal(rows.length, 1, 'the keyed row is in the tree');
  const buttons = findAll(rows[0], (n) => n.type === 'button');
  assert.ok(buttons.length > 0,
    'and its buttons are IN it — with the old alias this row was the string "peer-1" and this was 0');
});

/**
 * t-907 (Kelly's R3 on this gate, and Jim's A17 arriving on screen): the three PARSE refusals, each
 * reaching the sidebar as its own sentence, and none of them reaching the bridge.
 *
 * C8 above already pins that a refusal does not dial. What it could not see is WHICH sentence: the
 * choice was a ternary here, so `host-empty` and `port-invalid` could swap with nothing to notice,
 * and the third refusal did not exist — `[fe80::1` was not a refusal at all, it was a pairing attempt
 * against a host called `[fe80::1`.
 */
for (const [label, typed, port, key] of [
  ['C11 an empty host', '', '', 'teams.pairAddressHostRequired'],
  ['C12 an unclosed bracket', '[fe80::1', '', 'teams.pairAddressMalformed'],
  // t-907 R1 (Ryan's M1): he measured this one reaching the bridge and showing the NETWORK error
  // with `[fe80::1:53318` in it — the guard was there and this walked past it.
  ['C14 a nested bracket', '[[fe80::1]', '', 'teams.pairAddressMalformed'],
  ['C15 an embedded bracket', 'fe80::[1', '', 'teams.pairAddressMalformed'],
  ['C13 a port that is not a number', 'machine.local', 'abc', 'teams.pairAddressPortInvalid']
]) {
  test(`t-907 (${label}) gets its OWN sentence, and never reaches the bridge`, async () => {
    let dialled = 0;
    const handle = mountSidebar(async () => { dialled += 1; return { ok: true }; });
    await pairByAddress(handle, { host: typed, port });
    assert.equal(errorText(handle), translate(key),
      'the sentence is the one this refusal maps to, not the one the ternary happened to reach');
    assert.equal(dialled, 0, 'a malformed or missing address is refused here, not at the socket');
  });
}
