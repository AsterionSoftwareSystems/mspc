'use strict';

/**
 * t-562t: the plan -> steps WIRING, executably.
 *
 * bootstrapPlan() is pure and covered exhaustively in t562m. What that does NOT prove is that
 * bootstrapHiveServices() obeys it: that 'acquire' takes the lock, that 'resume' re-runs the steps
 * WITHOUT re-acquiring a lock we already hold, that 'skip' does nothing, and that a throw part-way
 * leaves the launch resumable. I first shipped that as a source assertion and declared the gap as a
 * residual, because bootstrapHiveServices() cannot be imported outside electron.
 *
 * It can still be RUN, though. The body is plain JS (no TS-only syntax), so this file lifts it by
 * brace counting and evaluates it inside a closure holding the two module-scope flags, with all 25
 * of its dependencies injected as spies — t838's technique, widened from one block to the function.
 *
 * THE PREMISE IS THE IMPORTANT PART. The body's external identifiers are extracted and compared to
 * an expected set. Add a dependency to bootstrapHiveServices and this file FAILS LOUDLY instead of
 * quietly faking something it has never heard of and reporting green. A harness that silently
 * tolerates a new dependency is how a fake ends up encoding the absence of the condition under test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');

/** Every module-level name bootstrapHiveServices() reaches for. Locals (gate, plan, r, told) and the
 *  two flags it owns are excluded — the flags live in the harness closure, like they live at module
 *  scope in index.ts. */
const DEPS = [
  'app', 'appIdentity', 'armAlwaysOnBeats', 'astralDefaultPreflight', 'bootstrapPlan', 'closingTime',
  'console', 'control', 'disconnectOrphanedAgents', 'ensureDefaultMissions', 'hive', 'hookServer',
  'integrationBroker', 'legacyCfgDir', 'memory', 'process', 'readConfig', 'reflector',
  'restoreDeliveryPauseInfo', 'runNamedBeat', 'startAstralIdleVerify', 'startEphemeralWorkerWatcher',
  'startWebhookDoneObserver', 'syncContextTriggers', 'syncMissions', 'telemetry'
];

function liftBody(src) {
  const at = src.indexOf('function bootstrapHiveServices(): HiveOpenGate {');
  assert.ok(at > 0, 'bootstrapHiveServices is gone from src/main/index.ts');
  let depth = 0;
  let i = src.indexOf('{', at);
  const from = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  assert.ok(i < src.length, 'unbalanced braces lifting bootstrapHiveServices');
  return src.slice(from + 1, i);
}

/** External roots the body actually uses, with comments and string/template literals removed first
 *  (prose mentions half these words). */
function externalRoots(body) {
  const code = body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  const roots = new Set();
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?=[.(])/g;
  let m;
  while ((m = re.exec(code))) roots.add(m[1]);
  for (const local of ['if', 'else', 'return', 'try', 'catch', 'void', 'new', 'typeof', 'function',
    'for', 'while', 'const', 'let', 'switch', 'gate', 'plan', 'r', 'told']) roots.delete(local);
  return [...roots].sort();
}

/** One simulated LAUNCH: a closure holding both module-scope flags, runnable repeatedly. */
function launch({ enabled = true, throwAt = null } = {}) {
  const calls = [];
  const log = (n) => { calls.push(n); if (throwAt === n) throw new Error(`boom at ${n}`); };
  let held = false;
  const events = [];

  const fakes = {
    app: { getVersion: () => '0.4.657', isPackaged: true, getAppPath: () => '/app' },
    appIdentity: { name: 'mspc', isolated: false },
    armAlwaysOnBeats: () => log('armAlwaysOnBeats'),
    // t-2062 S9: both new steps are logged, so (e) proves a disabled hive starts neither the idle
    // verify timer nor the default-backend preflight. The preflight is void-ed with a .catch in
    // index.ts, so the fake must return a thenable or that call throws here for the wrong reason.
    astralDefaultPreflight: () => { log('astralDefaultPreflight'); return Promise.resolve(); },
    bootstrapPlan: require('./load-ts.cjs')('src/main/hiveOpen.ts').bootstrapPlan,
    closingTime: { settleAfterRestart: () => { log('settleAfterRestart'); return []; } },
    console: { log: () => {}, error: () => {} },
    control: { replaceAutoDeliveryPauses: () => log('replaceAutoDeliveryPauses') },
    disconnectOrphanedAgents: () => log('disconnectOrphanedAgents'),
    ensureDefaultMissions: () => log('ensureDefaultMissions'),
    hive: {
      enabled: () => enabled,
      holdsLock: () => held,
      acquireLock: () => { log('acquireLock'); held = true; return { ok: true }; },
      ensureHive: () => log('ensureHive'),
      appendLog: (e) => { events.push(e.kind); log(`appendLog:${e.kind}`); },
      setRuntimeInfo: () => log('setRuntimeInfo'),
      setOrchestratorMaySpawn: () => log('setOrchestratorMaySpawn'),
      migrateTransientRoles: () => log('migrateTransientRoles'),
      startRouter: () => log('startRouter'),
      setOtelEndpoint: () => log('setOtelEndpoint')
    },
    hookServer: { start: () => log('hookServer.start') },
    integrationBroker: { start: () => { log('broker.start'); return Promise.resolve({ ok: true }); }, url: () => 'u' },
    legacyCfgDir: () => '/tmp/legacy',
    memory: { start: () => log('memory.start') },
    process: { execPath: '/x', versions: { electron: '30' }, platform: 'linux' },
    readConfig: () => ({ orchestratorMaySpawn: false, autoDeliveryPausedAgents: [], webhookTriggers: [] }),
    reflector: { start: () => log('reflector.start') },
    // t-951: no log line — it rides on replaceAutoDeliveryPauses' step and must not reorder the steps.
    restoreDeliveryPauseInfo: () => {},
    // t-2159 F10a: bootstrapHiveServices wraps hive.startRouter's tick in runNamedBeat, same as
    // every other beat (index.ts:~10277). The fake hive.startRouter below never actually calls
    // the callback it's given, so this never runs either -- it only needs to exist as a dependency.
    runNamedBeat: (label, fn) => fn(),
    startAstralIdleVerify: () => log('startAstralIdleVerify'),
    startEphemeralWorkerWatcher: () => log('startEphemeralWorkerWatcher'),
    startWebhookDoneObserver: () => log('startWebhookDoneObserver'),
    syncContextTriggers: () => log('syncContextTriggers'),
    syncMissions: () => log('syncMissions'),
    telemetry: { start: () => { log('telemetry.start'); return Promise.resolve({ ok: false }); } }
  };

  const body = liftBody(INDEX);
  // eslint-disable-next-line no-new-func
  const make = new Function(...DEPS, `
    let hiveAppStartLogged = false;
    let hiveServicesReady = false;
    return {
      run: () => { ${body} },
      flags: () => ({ appStart: hiveAppStartLogged, ready: hiveServicesReady })
    };
  `);
  const inst = make(...DEPS.map((d) => fakes[d]));
  return {
    run: () => { try { return { gate: inst.run() }; } catch (e) { return { threw: e.message }; } },
    flags: () => inst.flags(),
    calls,
    events,
    holds: () => held
  };
}

test('(premise) the harness knows EVERY dependency of bootstrapHiveServices', () => {
  const roots = externalRoots(liftBody(INDEX));
  assert.deepEqual(
    roots,
    [...DEPS].sort(),
    'bootstrapHiveServices gained or lost a dependency. Update DEPS and the fakes — do NOT delete this ' +
      'assertion: a harness that silently tolerates an unknown dependency reports green while faking ' +
      'something it has never heard of.'
  );
});

test('(a) acquire: the lock is taken, then the steps run, and the launch is marked ready LAST', () => {
  const L = launch();
  const { gate } = L.run();
  assert.deepEqual(gate, { ok: true });
  assert.equal(L.calls.filter((c) => c === 'acquireLock').length, 1, 'the lock must be acquired exactly once');
  assert.ok(L.calls.indexOf('acquireLock') < L.calls.indexOf('ensureHive'), 'the lock comes BEFORE ensureHive');
  assert.ok(L.calls.includes('startRouter'), 'the router must start');
  assert.equal(L.flags().ready, true);
  assert.deepEqual(L.events, ['app-start']);
});

test('(b) skip: once the lock is ours and the services are up, a second call does nothing', () => {
  const L = launch();
  L.run();
  const before = L.calls.length;
  const { gate } = L.run();
  assert.deepEqual(gate, { ok: true });
  assert.equal(L.calls.length, before, 'a skip must not run a single step again');
});

test('(c) RESUME: after a throw the lock is still held, and Try again re-runs the steps WITHOUT re-acquiring', () => {
  const L = launch({ throwAt: 'startRouter' });
  const first = L.run();
  assert.match(first.threw, /boom at startRouter/);
  // The lock was taken before the throw and is NOT given back — that is the whole card.
  assert.equal(L.holds(), true, 'the lock must still be held after a throw');
  assert.equal(L.flags().ready, false, 'a throw must leave the launch un-ready, so the next call resumes');

  const acquiresBefore = L.calls.filter((c) => c === 'acquireLock').length;
  const L2 = launch({ throwAt: 'startRouter' });
  L2.run();
  const second = L2.run(); // still throws at the same step, but it must have TRIED again
  assert.match(second.threw, /boom at startRouter/);
  assert.equal(
    L2.calls.filter((c) => c === 'acquireLock').length,
    acquiresBefore,
    'a resume must NEVER re-acquire a lock we already hold'
  );
  assert.equal(L2.calls.filter((c) => c === 'ensureHive').length, 2, 'resume re-runs ensureHive — the throw may have landed inside it');
  assert.equal(L2.calls.filter((c) => c === 'startRouter').length, 2, 'resume must retry the step that threw');
});

test('(d) the app-start marker survives a resume: once per LAUNCH, not once per attempt', () => {
  const L = launch({ throwAt: 'startRouter' });
  L.run();
  L.run();
  L.run();
  assert.deepEqual(
    L.events.filter((k) => k === 'app-start'),
    ['app-start'],
    'three attempts in one launch must log app-start exactly once'
  );
});

test('(e) skip when the hive is disabled: not even the lock is touched', () => {
  const L = launch({ enabled: false });
  assert.deepEqual(L.run().gate, { ok: true });
  assert.deepEqual(L.calls, [], 'a disabled hive must run nothing at all');
  assert.equal(L.holds(), false);
});
