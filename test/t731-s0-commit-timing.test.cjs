'use strict';

/**
 * t-731 S0: the hive's commit() runs `git add -A` + `git commit` synchronously on the Electron main thread
 * (spawnSync, 8 s timeout, up to 5 attempts) and, until now, nothing measured what it cost. t-729 had to
 * INFER the startup stalls after 21:36Z because log.jsonl had no commit timing. S0 changes no behaviour: it
 * times each commit() that reaches git and logs { kind: 'commit', ms, result, ok, attempts, msg }.
 * `result` ('committed' | 'nothing' | 'gave-up') keeps a real commit apart from a no-op: log.jsonl is TRACKED, so every
 * commit leaves a line the next `add -A` picks up, and mixing the two populations would dilute exactly the tail the
 * incident lived in. That cannot be separated afterwards, so the field ships with the measurement.
 *
 * The card's one promise is that this is pure measurement and cannot change behaviour. It is defended by PROPERTY tests
 * (an exception thrown inside the try exits commit() intact; one call writes one event; the no-op branch is
 * exercised) and by three mutations of the source run as POSITIVE CONTROLS on every run: each mutation must make its
 * property fail, so a property that could not fail cannot pass unnoticed.
 *
 * Real HiveManager, real git, in a temp home (the t529 pattern). No app, no window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const HIVE_TS = path.join(ROOT, 'src/main/hive.ts');
const HIVE = loadTs('src/main/hive.ts');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't731s0-'));

/** A manager over a temp home; CTH_TEST_CONFIG_DIR keeps hive scaffolding away from Electron's app object.
 *  `M` is the hive module to build it from: the real one, or a mutant (see loadMutant). */
function makeHive(M = HIVE) {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new M.HiveManager(() => home);
  return { mgr, root: path.join(home, 'hive') };
}

function resolveFile(dir, request) {
  const base = path.resolve(dir, request);
  for (const c of [base, `${base}.ts`, path.join(base, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  throw new Error(`cannot resolve ${request} from ${dir}`);
}

/** hive.ts with `edits` applied to its SOURCE text, transpiled and loaded like loadTs does. Every anchor must match
 *  EXACTLY once: a String.replace whose literal stopped matching is a silent no-op, and a control that silently
 *  stopped mutating would pass for the wrong reason (the t-656 lesson). It throws instead, naming the anchor. */
function loadMutant(edits) {
  let src = fs.readFileSync(HIVE_TS, 'utf8');
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    assert.equal(n, 1, `mutation anchor must match exactly once (matched ${n}): ${from.slice(0, 70)}`);
    src = src.replace(from, () => to);
  }
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true },
    fileName: HIVE_TS
  });
  const mod = { exports: {} };
  const req = (r) => {
    if (r.startsWith('.')) return loadTs(path.relative(ROOT, resolveFile(path.dirname(HIVE_TS), r)));
    if (r.startsWith('@shared/')) return loadTs(path.relative(ROOT, resolveFile(path.join(ROOT, 'src/shared'), r.slice('@shared/'.length))));
    return require(r);
  };
  new Function('module', 'exports', 'require', '__filename', '__dirname', out.outputText)(mod, mod.exports, req, HIVE_TS, path.dirname(HIVE_TS));
  return mod.exports;
}
const card = (id) => ({ id, title: 'a card', status: 'todo', detail: '', createdAt: new Date().toISOString() });
const commitEvents = (root) =>
  fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l)).filter((e) => e.kind === 'commit');

test('t-731 S0: every commit that reaches git is timed and logged as {kind:"commit", ms, ok, attempts, msg}', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // seeds the hive (hive: init) and commits the tasks write

  const events = commitEvents(root);
  const init = events.find((e) => e.msg === 'hive: init');
  const tasks = events.find((e) => e.msg === 'hive: tasks (1)');
  assert.ok(init, 'the init commit is on the record');
  assert.ok(tasks, 'the tasks commit is on the record');
  for (const e of [init, tasks]) {
    assert.equal(typeof e.ts, 'number');
    assert.ok(Number.isFinite(e.ms) && e.ms >= 0, `ms is a real duration, got ${e.ms}`);
    assert.equal(e.ok, true, 'a commit that landed is ok');
    assert.equal(e.result, 'committed', 'a real commit is told apart from a no-op');
    assert.equal(e.attempts, 1, 'the first attempt landed');
  }
});

test('t-731 S0: a commit that gives up is logged too, with ok:false, its attempt count, and a duration that spans the retries', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // hive exists and is clean
  const lock = path.join(root, '.git', 'index.lock');
  fs.writeFileSync(lock, ''); // fresh, so clearStaleLock (10 s) leaves it: every attempt fails on index.lock
  try {
    mgr.commit('hive: locked');
  } finally {
    fs.rmSync(lock, { force: true });
  }
  const e = commitEvents(root).filter((x) => x.msg === 'hive: locked').pop();
  assert.ok(e, 'the failed commit is on the record (logged in a finally, not only on success)');
  assert.equal(e.ok, false);
  assert.equal(e.result, 'gave-up');
  assert.equal(e.attempts, 5, 'all five attempts were made');
  assert.ok(e.ms >= 600, `ms spans the retry sleeps (50+100+150+200+250 ms), got ${e.ms}`);
});

test('t-731 S0: the message is truncated to 60 characters so one long subject cannot bloat log.jsonl', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]);
  mgr.commit('hive: ' + 'x'.repeat(200));
  const e = commitEvents(root).pop();
  assert.equal(e.msg.length, 60);
  assert.ok(e.msg.startsWith('hive: xxx'));
});

test('t-731 S0: behaviour is unchanged, the commit still lands in HEAD (tasks recovery reads it)', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-keep')]);
  const { spawnSync } = require('node:child_process');
  const show = spawnSync('git', ['show', 'HEAD:tasks.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(show.status, 0);
  assert.equal(JSON.parse(show.stdout).tasks[0].id, 't-keep', 'HEAD holds the ledger that was just written');
});

// ─── the promise: "pure measurement, it cannot change behaviour" ─────────────────────────────────────────────────────
// Each property takes the hive module to build from, throws when violated, and is run on the REAL module (must hold)
// and on a MUTANT (must fail). The value of a property test is that it can fail.

/** The state of a clean tree: what makes `git commit` answer "nothing to commit". */
function settle(root) {
  const id = ['-c', 'user.name=t731', '-c', 'user.email=t731@local'];
  spawnSync('git', [...id, 'add', '-A'], { cwd: root });
  spawnSync('git', [...id, 'commit', '-q', '-m', 'settle'], { cwd: root });
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim(), '',
    'precondition: the tree really is clean, so commit() takes its no-op branch');
}

function propNothingBranch(M) {
  const { mgr, root } = makeHive(M);
  mgr.writeTasks([card('t-1')]);
  settle(root);
  mgr.commit('hive: nothing');
  const e = commitEvents(root).filter((x) => x.msg === 'hive: nothing').pop();
  assert.ok(e, 'the no-op call is on the record');
  assert.equal(e.result, 'nothing', `no-op logged as result:'${e.result}', expected 'nothing'`); // own text: Node's generated diff differs by version
  assert.equal(e.ok, true, 'a no-op is not a failure');
  assert.equal(e.attempts, 1);
}

function propExceptionIntact(M) {
  const { mgr, root } = makeHive(M);
  mgr.writeTasks([card('t-1')]);
  mgr.prepareRepoSync = () => { throw new Error('t731-boom'); }; // inside commit()'s try, before any git call
  assert.throws(() => mgr.commit('hive: boom'), /t731-boom/, 'an exception from inside the try must leave commit() intact, not be swallowed');
  const e = commitEvents(root).filter((x) => x.msg === 'hive: boom').pop();
  assert.ok(e, 'and the call is still timed (the log runs in a finally)');
  assert.equal(e.result, 'gave-up');
  assert.equal(e.attempts, 0, 'it never reached git');
}

function propOneEventPerCall(M) {
  const { mgr, root } = makeHive(M);
  mgr.writeTasks([card('t-1')]);
  const before = commitEvents(root).length;
  fs.writeFileSync(path.join(root, 'probe.txt'), 'x'); // something to commit
  mgr.commit('hive: one');
  assert.equal(commitEvents(root).length - before, 1, 'one commit() call writes exactly one commit event (presence is not uniqueness)');
}

test("t-731 S0: a commit with nothing to commit is logged as result:'nothing' (ok:true, attempts:1), apart from a real commit", () => {
  propNothingBranch(HIVE);
});

test("t-731 S0: an exception thrown inside commit()'s try exits commit() intact, and the give-up is still timed", () => {
  propExceptionIntact(HIVE);
});

test('t-731 S0: one commit() call writes exactly one commit event', () => {
  propOneEventPerCall(HIVE);
});

// The mutations Oscar found green against the first version, now controls: each is applied to the source and its
// property must FAIL on it, on every run.
const LOG_LINE = "      this.appendLog({ kind: 'commit', mode: 'sync', ms: Math.round(performance.now() - t0), result, ok: result !== 'gave-up', attempts, msg: message.slice(0, 60) });";
const ENV_LINE = "timeout: 8000, env: { ...process.env, LC_ALL: 'C' }"; // git()'s own line: the async runner (S1) has the same env text
const NOTHING_LINE = "if (/nothing to commit/i.test(commit.out + commit.err)) { result = 'nothing'; return; }";

test('t-731 S0 control M1: a `return` added inside the finally swallows every exception from the try, and the property catches it', () => {
  const M = loadMutant([[LOG_LINE, `${LOG_LINE}\n      return;`]]);
  assert.throws(() => propExceptionIntact(M), /must leave commit\(\) intact/, 'the exception-intact property must FAIL on the mutant, for that reason');
});

test("t-731 S0 control M2: the 'nothing to commit' branch logging as a give-up is caught", () => {
  const M = loadMutant([[NOTHING_LINE, NOTHING_LINE.replace("result = 'nothing'", "result = 'gave-up'")]]);
  assert.throws(() => propNothingBranch(M), /no-op logged as result:'gave-up'/, 'the no-op property must FAIL on the mutant, by reading gave-up where nothing is expected');
});

test('t-731 S0 control M3: a second appendLog per call is caught (uniqueness, not presence)', () => {
  const M = loadMutant([[LOG_LINE, `${LOG_LINE}\n${LOG_LINE}`]]);
  assert.throws(() => propOneEventPerCall(M), /exactly one commit event/, 'the one-event-per-call property must FAIL on the mutant, for that reason');
});

// git prints "nothing to commit" TRANSLATED. Found while writing the no-op property: under LANG=es_AR.UTF-8 (this floor's
// language) it says "nada para hacer commit", commit()'s /nothing to commit/ never matched, and every no-op would have been
// logged as a give-up, mixing the very populations `result` exists to separate. LC_ALL=C on the git child fixes the read.
// `locale -a` can list es_AR.utf8 as "installed" on windows-2022's runner (likely via Git for
// Windows' own bundled MSYS locale data) while the git.exe binary that actually runs there never
// translates its own messages under it -- confirmed by a CI run where this listing was true but
// the control below still read English. Real git translation is a Linux distro-packaging matter
// (gettext .mo files bundled with the system git), so gate on that too (t-2154).
const HAS_ES = process.platform === 'linux'
  && (spawnSync('locale', ['-a'], { encoding: 'utf8' }).stdout || '').toLowerCase().includes('es_ar.utf8');
const inSpanish = (fn) => {
  const prev = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
  process.env.LC_ALL = 'es_AR.UTF-8'; process.env.LANG = 'es_AR.UTF-8';
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
};

test("t-731 S0: the no-op is recognised whatever language git speaks (es_AR prints 'nada para hacer commit')", (t) => {
  if (!HAS_ES) { t.skip('the es_AR.utf8 locale is not installed on this machine, so git cannot be made to speak Spanish here'); return; }
  inSpanish(() => propNothingBranch(HIVE));
});

test('t-731 S0 control M4: git() without LC_ALL=C misreads the translated no-op as a give-up, and the property catches it', (t) => {
  if (!HAS_ES) { t.skip('the es_AR.utf8 locale is not installed on this machine, so the mutant cannot be told apart here'); return; }
  const M = loadMutant([[ENV_LINE, 'timeout: 8000, env: process.env']]);
  assert.throws(() => inSpanish(() => propNothingBranch(M)), /no-op logged as result:'gave-up'/, 'must FAIL on the mutant by reading gave-up');
});
