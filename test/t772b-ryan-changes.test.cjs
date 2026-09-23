'use strict';

/**
 * t-772 first pass (Ryan, review-t772-ryan.md) — the five findings, each pinned where he asked for
 * it: in the committed code, behaviourally, so that undoing the fix is red.
 *
 *   H1  a failed close was FORGOTTEN. Because each step drops its module reference before the call
 *       that can throw (the t-772 fix that stops a dead layer looking current), a close that failed
 *       took its handle with it: the next stop had nothing to retry, found no failures and
 *       published ok — and startTeamLink runs on every config write, so an unrelated settings save
 *       erased the only warning while the socket was still open. Discovery.stop() had the same
 *       shape one level down: it swallowed every close error and nulled the socket anyway.
 *   H2  turning a write error into `false` (t-772's own change) gave ensureSelf a new fail-open: it
 *       cached and returned a team_id that never reached the disk, so the next instance minted a
 *       different one.
 *   M3  the three self-rename IPCs answered ok over a refused write.
 *   M4  the Command Center's Teams switch — the surface the card names — still dropped its answer.
 *   M5  a consent save left `busy` stuck true when the snapshot refresh failed, disabling every
 *       switch until the panel was remounted.
 *
 * M4 and M5 are driven through the REAL components: the actual onChange/save callbacks, mounted
 * with a minimal hooks runtime (the t-774 harness idiom), so removing the error-state assignment
 * is red — which Ryan showed the helper-level tests alone could not do.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const React = require('react');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const LAYER = loadTs('src/main/teamlink/layer.ts');
const TL = loadTs('src/main/teamlink/teamlink.ts');
const STORE = loadTs('src/main/teamlink/store.ts');
const CONTROLS = loadTs('src/main/teamlink/controls.ts');
const DISCOVERY = loadTs('src/main/teamlink/discovery.ts');

/* ───────────────────────────── H1: the teardown ───────────────────────────── */

test('t-772 R1/H1: a close that failed stays pending, is retried, and keeps the stop dirty until it works', () => {
  const teardown = new LAYER.LayerTeardown();
  let discoveryCloses = 0;
  let discoveryWorks = false;
  const closed = [];
  // The handle is captured by the closer, exactly as index.ts's detach-then-close does it.
  const steps = () => ([
    { name: 'discovery', run: () => { discoveryCloses += 1; if (!discoveryWorks) throw new Error('EBUSY: close refused'); closed.push('discovery'); } },
    { name: 'pairing server', run: () => closed.push('pairing server') }
  ]);

  const first = teardown.run(steps());
  assert.equal(first.ok, false);
  assert.deepEqual(first.failures, [{ step: 'discovery', message: 'EBUSY: close refused' }]);
  assert.deepEqual(closed, ['pairing server'], 'the steps after the failure still ran');

  // The stop that matters: an unrelated config save re-enters the teardown with NOTHING to do
  // (the layer is already down). It must not answer "clean" while that socket is still open.
  const second = teardown.run([]);
  assert.equal(second.ok, false, 'a no-op stop cannot clear an unresolved failure');
  assert.deepEqual(second.failures, [{ step: 'discovery', message: 'EBUSY: close refused' }]);
  assert.equal(discoveryCloses, 2, 'it was retried, not merely remembered');
  assert.equal(LAYER.teardownFailureSummary(second) !== null, true, 'and the operator is still being told');

  discoveryWorks = true;
  const third = teardown.run([]);
  assert.deepEqual(third, { ok: true, failures: [] }, 'once it actually closes, the warning goes');
  assert.deepEqual(closed, ['pairing server', 'discovery']);
  assert.deepEqual(teardown.unresolved(), []);
  assert.equal(LAYER.teardownFailureSummary(third), null);
  assert.deepEqual(teardown.run([]), { ok: true, failures: [] }, 'and it is not retried forever');
});

test('t-772 R1/H1: Discovery.stop reports a close it could not perform, and keeps the socket to retry', (t) => {
  const realCreate = dgram.createSocket;
  let closeAttempts = 0;
  let closeWorks = false;
  const socket = {
    on() { return socket; },
    bind() { /* never actually binds in this test */ },
    send() {},
    close() { closeAttempts += 1; if (!closeWorks) { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e; } }
  };
  dgram.createSocket = () => socket;
  t.after(() => { dgram.createSocket = realCreate; });

  const discovery = new DISCOVERY.Discovery({
    selfFacts: () => ({ team_id: 'id', fingerprint: 'fp', pubkey: 'pk', mspc_version: '0.4.653', team_protocol: 1 }),
    currentCodename: () => 'Quiet Stapler',
    os: 'linux',
    onCandidate: () => {}
  });
  discovery.start();

  // It used to `catch { }` here and null the socket: the caller was told the announce had stopped,
  // and the only handle that could ever close it was gone.
  assert.throws(() => discovery.stop(), /EBUSY/, 'the failure reaches the teardown that must report it');
  assert.equal(closeAttempts, 1);
  closeWorks = true;
  assert.doesNotThrow(() => discovery.stop(), 'the handle was kept, so this is a real retry');
  assert.equal(closeAttempts, 2);
  assert.doesNotThrow(() => discovery.stop(), 'and once closed, stopping again is nothing');
  assert.equal(closeAttempts, 2);
});

test('t-772 R1/H1: a socket that was ALREADY closed is not a failure — that is the state we wanted', (t) => {
  const realCreate = dgram.createSocket;
  const socket = {
    on() { return socket; }, bind() {}, send() {},
    close() { const e = new Error('Not running'); e.code = 'ERR_SOCKET_DGRAM_NOT_RUNNING'; throw e; }
  };
  dgram.createSocket = () => socket;
  t.after(() => { dgram.createSocket = realCreate; });
  const discovery = new DISCOVERY.Discovery({
    selfFacts: () => ({ team_id: 'id', fingerprint: 'fp', pubkey: 'pk', mspc_version: '0.4.653', team_protocol: 1 }),
    currentCodename: () => 'Quiet Stapler', os: 'linux', onCandidate: () => {}
  });
  discovery.start();
  assert.doesNotThrow(() => discovery.stop(), 'benign: nothing is left open, so nothing is reported');
});

/* ─────────────────── H2 / M3: the remaining persistence callers ─────────────────── */

const dirsFor = (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t772b-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { hiveRoot: path.join(home, 'hive'), userData: path.join(home, 'user') };
};
const linkFor = (d) => new TL.TeamLink({
  hiveRoot: () => d.hiveRoot, userDataDir: () => d.userData,
  hostName: 'Escritorio', mspcVersion: '0.4.653', capabilities: []
});

/** Refuse every teams.json write at the syscall, the way a full or read-only disk does. */
function refuseWrites(t) {
  const realWrite = fs.writeFileSync;
  let failing = true;
  fs.writeFileSync = (file, data, ...rest) => {
    if (failing && path.basename(String(file)).startsWith('teams.json')) { const e = new Error('EIO: i/o error, write'); e.code = 'EIO'; throw e; }
    return realWrite(file, data, ...rest);
  };
  t.after(() => { fs.writeFileSync = realWrite; });
  return () => { failing = false; };
}

test('t-772 R1/H2: an identity that did not persist is never served as this machine\'s identity', (t) => {
  const d = dirsFor(t);
  const heal = refuseWrites(t);

  const first = linkFor(d);
  const a = first.ensureSelf();
  const b = first.ensureSelf();
  assert.equal(a.team_id, b.team_id, 'stable within the process, so the announce does not flap');
  assert.equal(fs.existsSync(path.join(d.hiveRoot, 'teams.json')), false, 'nothing reached the disk — that is the whole point');

  // The bug Ryan reproduced, stated where it bites: A was CACHED as this instance's durable
  // identity. The disk then comes back — and nothing ever writes, because the cache answers first.
  // The machine keeps announcing an identity that is on no disk anywhere, and the next restart
  // mints yet another one. So the discriminating question is what happens after the fault clears.
  heal();
  const afterHealing = first.ensureSelf();
  assert.equal(fs.existsSync(path.join(d.hiveRoot, 'teams.json')), true,
    'the identity being served is written the moment it can be: an uncached provisional one retries');
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.team_id, afterHealing.team_id, 'what is served is what is stored');
  assert.equal(linkFor(d).ensureSelf().team_id, afterHealing.team_id, 'and the next restart agrees');
  assert.notEqual(afterHealing.team_id, a.team_id, 'the provisional one was never promoted behind our back');
});

test('t-772 R1/M3: a rename that did not reach the disk is reported, with the STORED name', (t) => {
  const d = dirsFor(t);
  const link = linkFor(d);
  link.ensureSelf();
  assert.deepEqual(CONTROLS.selfRenameRequest(link, 'codename', 'Brave Calculator'),
    { ok: true, codename: 'Brave Calculator', team_name: undefined });

  const heal = refuseWrites(t);
  const refused = CONTROLS.selfRenameRequest(link, 'codename', 'Not Saved');
  assert.equal(refused.ok, false, 'this answered { ok: true } over an unchanged teams.json');
  assert.match(refused.error, /could not be written/);
  assert.equal(refused.codename, 'Brave Calculator', 'the panel is shown what is stored, not what was typed');
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.codename, 'Brave Calculator');

  const refusedTeam = CONTROLS.selfRenameRequest(link, 'teamName', 'Scranton');
  assert.equal(refusedTeam.ok, false);
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.team_name, undefined);
  const refusedReset = CONTROLS.selfRenameRequest(link, 'resetCodename', undefined);
  assert.equal(refusedReset.ok, false);
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.codename, 'Brave Calculator', 'the override is still there');

  heal();
  assert.equal(CONTROLS.selfRenameRequest(link, 'teamName', 'Scranton').ok, true);
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.team_name, 'Scranton');
  // The shape checks that were inline in index.ts survive the move.
  assert.deepEqual(CONTROLS.selfRenameRequest(link, 'codename', '   '), { ok: false, error: 'invalid name', codename: 'Brave Calculator' });
  assert.deepEqual(CONTROLS.selfRenameRequest(null, 'codename', 'x'), { ok: false, error: 'teams is not enabled', codename: '' });
});

/* ───────────── M4 / M5: the operator has to SEE it, in the real components ───────────── */

/** A minimal hooks runtime: state cells keyed by call order, re-running the component when a
 *  setter fires — the same idiom t-774 uses, so the production code faces React's own rule. */
function mount(render) {
  const cells = [];
  let cursor = 0;
  let tree = null;
  let depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory) { const i = cursor++; if (!(i in cells)) cells[i] = { v: factory() }; return cells[i].v; },
    useCallback: (cb) => cb,
    useEffect() { cursor++; },
    createElement: React.createElement,
    Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; tree = render(react); } finally { depth -= 1; } }
  run();
  return { get: () => tree };
}

const STUB_PREFIXES = ['@/scene/', './scene/', '@/design/', './KnightRiderInfoCard'];

/** Compile ONE exported function out of a .tsx, with its free identifiers supplied by the caller.
 *  The source is the committed file's own text, sliced at the function boundary — no copy of the
 *  logic lives in this test. */
function compileFunction(relative, name, react, scope) {
  const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  const marker = `export function ${name}(`;
  const from = source.indexOf(marker);
  assert.ok(from >= 0, `${name} is exported from ${relative}`);
  const rest = source.slice(from);
  const end = rest.indexOf('\n}\n');
  assert.ok(end > 0, `${name} has a top-level closing brace`);
  const body = rest.slice(0, end + 2).replace(`export function ${name}`, `function ${name}`);
  const out = ts.transpileModule(`${body}\nmodule.exports = ${name};`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: path.join(ROOT, relative)
  });
  const mod = { exports: {} };
  const names = ['useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', ...Object.keys(scope)];
  const values = [react.useState, react.useEffect, react.useRef, react.useMemo, react.useCallback, ...Object.values(scope)];
  new Function('module', 'exports', 'require', ...names, out.outputText)(
    mod, mod.exports, (request) => (request === 'react/jsx-runtime' ? require('react/jsx-runtime') : require(request)), ...values);
  return mod.exports;
}

/** Compile one .tsx against stubs and return its exports. */
function component(relative, stubs, react) {
  const file = path.join(ROOT, relative);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    // The hooks come from the shim (that is the point); ELEMENT creation uses React's own jsx
    // runtime. A hand-rolled `jsx: createElement` silently drops the children of every keyed
    // element — the third argument to createElement is children, not the key — which made a
    // mapped list look empty and is exactly the kind of harness artefact that fakes a green test.
    if (request === 'react') return react;
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (request in stubs) return stubs[request];
    // Whole subtrees this test does not measure (the office scene pulls import.meta, which has no
    // meaning once transpiled to CommonJS). Stubbed by prefix rather than one file at a time.
    if (STUB_PREFIXES.some((prefix) => request.startsWith(prefix))) {
      return new Proxy({}, { get: () => () => null });
    }
    if (request.startsWith('@/') || request.startsWith('@shared/') || request.startsWith('.')) {
      const resolved = request.startsWith('@/') ? path.join('src/renderer/src', request.slice(2))
        : request.startsWith('@shared/') ? path.join('src/shared', request.slice(8))
          : path.join(path.dirname(relative), request);
      // No silent {} fallback: a module that fails to load here would otherwise turn into an
      // undefined function and a swallowed rejection, which is the very bug class under test.
      const asTs = /\.(ts|tsx|json)$/.test(resolved) ? resolved : `${resolved}.ts`;
      if (fs.existsSync(path.join(ROOT, asTs))) return loadTs(asTs);
      // A sibling .tsx this test does not measure: a marker stub, so the tree stays walkable and a
      // missing module can never masquerade as an undefined function.
      const name = path.basename(resolved);
      return new Proxy({}, { get: () => (props) => react.createElement('div', { 'data-stub': name }, props?.children) });
    }
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

/** Every host element of a tag, anywhere in the tree. */
function findTag(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findTag(n, tag, out); return out; }
  if (node.type === tag) out.push(node);
  if (node.props && node.props.children !== undefined) findTag(node.props.children, tag, out);
  return out;
}
const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'object' && node ? textOf(node.props?.children) : String(node ?? ''));
const settle = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await Promise.resolve(); };

test('t-772 R1/M4: the Command Center\'s Teams switch shows a refused write instead of swallowing it', async () => {
  const calls = [];
  let reply = Promise.resolve({ ok: false, error: 'config could not be written' });
  global.window = { cth: {
    updateConfig: (patch) => { calls.push(patch); return reply; },
    teamsSnapshot: async () => ({ enabled: true })
  } };
  // The panel's module scope touches browser globals on the way in; this is the DOM's `self`,
  // which node only has under a browser-ish global.
  global.self = globalThis;

  // The whole panel does not transpile in isolation (its import chain reaches the office scene
  // and browser-only modules), so the COMMITTED TeamsPage function is compiled on its own, with
  // its real dependencies — applyTeamsAction included — and the hooks shim underneath. What runs
  // here is the source that ships; removing its error handling is red.
  const harness = mount((react) => {
    const TeamsPage = compileFunction('src/renderer/src/components/CommandCenterPanel.tsx', 'TeamsPage', react, {
      useTranslation: () => ({ t: (k) => k }),
      useStore: (sel) => sel({ teamsSnapshot: { enabled: true } }),
      applyTeamsAction: loadTs('src/renderer/src/teams/applyChange.ts').applyTeamsAction,
      // The page also mounts the sidebar section; this test is about the switch above it.
      TeamsSidebarSection: () => null
    });
    return TeamsPage();
  });

  const toggle = findTag(harness.get(), 'input').find((i) => i.props['data-teams-page-enable']);
  assert.ok(toggle, 'the Teams switch is on the page');
  await toggle.props.onChange({ target: { checked: false } });
  await settle();

  assert.deepEqual(calls, [{ teams: { enabled: false } }]);
  const error = findTag(harness.get(), 'p').find((p) => p.props['data-teams-page-error']);
  assert.ok(error, 'a refused write is on screen, not only in the promise nobody read');
  assert.equal(textOf(error.props.children), 'config could not be written');

  // And a handler that THROWS — the unhandled rejection Ryan reproduced — reaches the same line.
  reply = Promise.reject(new Error('ipc is gone'));
  await findTag(harness.get(), 'input').find((i) => i.props['data-teams-page-enable']).props.onChange({ target: { checked: true } });
  await settle();
  assert.equal(textOf(findTag(harness.get(), 'p').find((p) => p.props['data-teams-page-error']).props.children), 'ipc is gone');

  // The control: when the write succeeds there is nothing to show.
  reply = Promise.resolve({ ok: true });
  await findTag(harness.get(), 'input').find((i) => i.props['data-teams-page-enable']).props.onChange({ target: { checked: true } });
  await settle();
  assert.equal(findTag(harness.get(), 'p').some((p) => p.props['data-teams-page-error']), false);
  delete global.window; delete global.self;
});

test('t-772 R1/M5: a snapshot refresh that fails releases busy and keeps the write\'s verdict', async () => {
  let controlsReply = Promise.resolve({ ok: false, error: 'disk refused' });
  let snapshotFails = true;
  global.window = { cth: {
    teamsSetPeerControls: () => controlsReply,
    teamsSnapshot: () => (snapshotFails ? Promise.reject(new Error('snapshot unavailable')) : Promise.resolve({ enabled: true, peers: [] })),
    updateConfig: async () => ({ ok: true })
  } };

  const snapshot = { enabled: true, self: { team_id: 'self', codename: 'Quiet Stapler', fingerprint: 'f'.repeat(64), host_name: 'h' },
    peers: [{ team_id: 'peer', team_name: 'Stamford', fingerprint: 'a'.repeat(64), role: 'normal',
      orchestrationConsent: false, shareCapabilities: false, shareResources: false, orchestratorConfirmed: false }] };

  let TeamsSettings = null;
  const harness = mount((react) => {
    if (!TeamsSettings) {
      TeamsSettings = component('src/renderer/src/components/TeamsSettings.tsx', {
        'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
        './PixelButton': { PixelButton: (props) => react.createElement('button', props, props.children) },
        '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot, setTeamsSnapshot: () => {} }) }
      }, react).TeamsSettings;
    }
    return TeamsSettings({ config: { teams: { enabled: true, discovery: true } } }, react);
  });

  const consentSwitch = () => findTag(harness.get(), 'input').find((i) => i.props['data-peer-control'] === 'orchestrationConsent');
  assert.ok(consentSwitch(), 'the peer controls are rendered');
  assert.equal(consentSwitch().props.disabled, false, 'not busy before the click');
  await consentSwitch().props.onChange({ target: { checked: true } });
  await settle();

  // The stuck state: every switch and both role buttons disabled until the panel was remounted.
  assert.equal(consentSwitch().props.disabled, false, 'busy was released although the refresh failed');
  const alert = findTag(harness.get(), 'p').find((p) => p.props.role === 'alert');
  assert.ok(alert, 'and the write\'s own verdict is still the one on screen');
  assert.equal(textOf(alert.props.children), 'disk refused');

  // A write that DID persist, with a refresh that fails, must not be described as a failure.
  controlsReply = Promise.resolve({ ok: true });
  await consentSwitch().props.onChange({ target: { checked: false } });
  await settle();
  const note = findTag(harness.get(), 'p').find((p) => p.props.role === 'alert');
  assert.equal(note ? textOf(note.props.children) : '', 'snapshot unavailable',
    'the refresh failure is reported as itself, not as a failed permission change');

  snapshotFails = false;
  await consentSwitch().props.onChange({ target: { checked: true } });
  await settle();
  assert.equal(findTag(harness.get(), 'p').some((p) => p.props.role === 'alert'), false, 'a clean save says nothing');
  delete global.window;
});
