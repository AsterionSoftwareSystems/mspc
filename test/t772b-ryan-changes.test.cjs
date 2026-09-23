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
const GATEWAY = loadTs('src/main/teamlink/gateway.ts');
const net = require('node:net');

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

test('t-772 R2/M6: a failure with no words is still a failure — it is retained and retried', () => {
  const teardown = new LAYER.LayerTeardown();
  let attempts = 0;
  let works = false;
  // `new Error('')` is what a wrapper that rethrows an empty rejection produces. The old
  // `if (error)` on the message string read it as success: the closer was dropped and the stop
  // reported clean over a resource nobody had closed.
  const step = { name: 'pairing server', run: () => { attempts += 1; if (!works) throw new Error(''); } };

  const first = teardown.run([step]);
  assert.equal(first.ok, false, 'an empty message is not an empty failure');
  assert.equal(first.failures.length, 1);
  assert.match(first.failures[0].message, /refused to close without saying why/, 'and the operator still gets words');
  const second = teardown.run([]);
  assert.equal(second.ok, false);
  assert.equal(attempts, 2, 'it was retained and retried');
  works = true;
  assert.deepEqual(teardown.run([]), { ok: true, failures: [] });
});

test('t-772 R2/H1: the REAL pairing-server close stays retryable after it fails', (t) => {
  const realCreate = net.createServer;
  let closeAttempts = 0;
  let closeWorks = false;
  const destroyed = [];
  const server = {
    on() { return server; },
    listen() {},
    close() { closeAttempts += 1; if (!closeWorks) throw new Error('EBUSY: close refused'); }
  };
  net.createServer = () => server;
  t.after(() => { net.createServer = realCreate; });

  const handle = GATEWAY.startPairingServer({
    port: 53318, bindHost: '127.0.0.1',
    sign: () => 'sig', buildOwnHandshake: () => ({ team_id: 'id', pubkey: 'pk', fingerprint: 'fp' }),
    onCandidate: () => {}, verifyPeer: () => true
  });
  // A socket the server accepted, so the retry has something to release as well.
  const socket = { destroy() { destroyed.push('socket'); } };

  const teardown = new LAYER.LayerTeardown();
  const first = teardown.run([{ name: 'pairing server', run: () => handle.close() }]);
  assert.equal(first.ok, false, 'the close threw, so the stop is dirty');
  assert.equal(closeAttempts, 1);

  // The bug: `closed = true` was set BEFORE the cleanup, so every later call returned at the flag
  // and the retained retry could never reach the resource — the second stop reported clean over a
  // listener that was still up.
  const second = teardown.run([]);
  assert.equal(second.ok, false, 'a retry that cannot reach the resource must not read as success');
  assert.equal(closeAttempts, 2, 'the retry really attempted the underlying close');

  closeWorks = true;
  const third = teardown.run([]);
  assert.deepEqual(third, { ok: true, failures: [] }, 'and the warning goes only once it closed');
  assert.equal(closeAttempts, 3);
  assert.deepEqual(teardown.run([]), { ok: true, failures: [] }, 'then it stops retrying');
  void socket; void destroyed;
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

test('t-772 R2/H2: an identity that is not on disk is refused for publication, not merely logged', (t) => {
  const d = dirsFor(t);
  const heal = refuseWrites(t);
  const link = linkFor(d);

  const refused = link.durableSelf();
  assert.equal(refused.ok, false, 'nothing may be announced while teams.json holds no identity');
  assert.equal(refused.reason, 'write-refused');
  assert.ok(refused.record.team_id, 'a record still exists for local display — it just cannot be published');
  assert.equal(fs.existsSync(path.join(d.hiveRoot, 'teams.json')), false);

  heal();
  const durable = link.durableSelf();
  assert.equal(durable.ok, true, 'once it is written, it may be published');
  assert.equal(STORE.readTeamsStore(d.hiveRoot).self.team_id, durable.record.team_id, 'and what would be announced is what is stored');
  assert.notEqual(durable.record.team_id, refused.record.team_id, 'the provisional one was never promoted');

  // A store that cannot be READ is the other half of the same rule (t-765's case).
  const unreadable = new TL.TeamLink({ hiveRoot: () => d.hiveRoot, userDataDir: () => d.userData,
    hostName: 'Escritorio', mspcVersion: '0.4.653', capabilities: [] });
  const realRead = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => {
    if (path.basename(String(file)).startsWith('teams.json')) { const e = new Error('EIO'); e.code = 'EIO'; throw e; }
    return realRead(file, ...rest);
  };
  t.after(() => { fs.readFileSync = realRead; });
  const blind = unreadable.durableSelf();
  assert.equal(blind.ok, false);
  assert.equal(blind.reason, 'store-unreadable');

  // And no hive root at all: there is nowhere for an identity to be durable.
  const rootless = new TL.TeamLink({ hiveRoot: () => null, userDataDir: () => d.userData,
    hostName: 'Escritorio', mspcVersion: '0.4.653', capabilities: [] });
  assert.equal(rootless.durableSelf().ok, false);
});

test('t-772 R2/H2 WIRING: startTeamLink refuses before it builds a single transport', () => {
  // The guard is the test above, over the code that answers the question. This is the ordering it
  // depends on: the refusal returns BEFORE discovery, the pairing server, or the status store
  // exist — Ryan's point was that a closure which captured the provisional identity would keep it
  // for the life of the layer, so re-reading later would not have helped.
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let start = null;
  const find = (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === 'startTeamLink') start = n; ts.forEachChild(n, find); };
  find(sf);
  assert.ok(start, 'startTeamLink is still a function declaration');
  const body = start.body.getText(sf);
  const guard = body.indexOf('const identity = link.durableSelf();');
  assert.ok(guard >= 0, 'the layer asks whether the identity is durable');
  const refusal = body.indexOf('if (!identity.ok) {');
  assert.ok(refusal > guard && body.slice(refusal, refusal + 400).includes('return;'), 'and returns when it is not');
  for (const publisher of ['new Discovery(', 'startPairingServer(', 'new TeamStatusStore(']) {
    const at = body.indexOf(publisher);
    assert.ok(at > refusal, `${publisher} happens only after the refusal`);
  }
  assert.ok(body.indexOf('const self = identity.record;') > refusal, 'and the identity used downstream is the durable one');
  // Every PUBLICATION of the identity goes through the durable answer. The remaining
  // `ensureSelf().role` reads are policy inputs, not publications, and their degraded value is the
  // conservative one ('normal'); the signed pairing disclosure is a publication, so it asks too.
  assert.match(body, /const disclosable = link\.durableSelf\(\);[\s\S]{0,400}signOwnConfirm\(disclosable\.record/,
    'the signed pairing disclosure publishes only a durable identity');
  for (const remaining of body.match(/link\.ensureSelf\(\)[^;,)]*/g) ?? []) {
    assert.match(remaining, /\.role$/, `an unchecked self record is read only for policy, not published: ${remaining}`);
  }
});

/** Refuse every teams.json READ, the way an EIO does once the app is already up. */
function refuseReads(t) {
  const realRead = fs.readFileSync;
  let failing = true;
  fs.readFileSync = (file, ...rest) => {
    if (failing && path.basename(String(file)).startsWith('teams.json')) { const e = new Error('EIO: i/o error, read'); e.code = 'EIO'; throw e; }
    return realRead(file, ...rest);
  };
  t.after(() => { fs.readFileSync = realRead; });
  return () => { failing = false; };
}

test('t-772 R2 INVARIANT: once the identity is durable, a LATER read failure cannot change what is published', (t) => {
  // Ryan's approval of R2 rests on this sentence rather than on my wiring regex, which only scans
  // startTeamLink: the begin/confirm/role IPCs live outside it and still call ensureSelf. They are
  // safe because the layer exists only after durableSelf() said yes, and from that moment the
  // cached identity IS the stored one. That is an invariant, so it belongs in the suite and not in
  // a reviewer's head.
  const d = dirsFor(t);
  const link = linkFor(d);

  const durable = link.durableSelf();
  assert.equal(durable.ok, true, 'the layer would come up');
  const saved = STORE.readTeamsStore(d.hiveRoot).self.team_id;
  assert.equal(durable.record.team_id, saved, 'and it publishes what is on disk');

  // The disk goes away AFTER startup — a backup tool holding the file, an EIO, a yanked drive.
  const heal = refuseReads(t);
  assert.equal(link.ensureSelf().team_id, saved,
    'every publication outside startTeamLink (the pairing handshake, the confirm disclosure, the role request) goes through this');
  assert.equal(link.currentCodename(), link.currentCodename(), 'and the announced name is stable with it');
  assert.equal(link.durableSelf().ok, true, 'the identity is still the durable one: it was never in doubt, only the file is');
  assert.equal(link.durableSelf().record.team_id, saved);

  // The contrast that shows WHY the cache is what makes those paths safe: a fresh instance under
  // the same fault has never seen the stored identity, so it refuses to publish at all.
  const cold = linkFor(d);
  const refused = cold.durableSelf();
  assert.equal(refused.ok, false, 'no cache, no durable identity, no publication');
  assert.equal(refused.reason, 'store-unreadable');
  assert.notEqual(refused.record.team_id, saved, 'what it holds is the provisional record, which is exactly why it may not be published');

  heal();
  assert.equal(link.ensureSelf().team_id, saved, 'and when the file comes back, nothing has moved');
  assert.equal(linkFor(d).durableSelf().record.team_id, saved, 'including for a new instance');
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
