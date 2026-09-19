'use strict';

/**
 * t-743: ENOENT from spawn does not say WHICH path was missing.
 *
 * t-740 gave the spawn failure its own message — and got the cause wrong.
 * `spawn('git', …)` reports ENOENT both when the git binary cannot be found and
 * when `cwd` does not exist, with the same code and the same text. So a user
 * whose repository folder had been deleted, renamed, or left on an unmounted
 * drive was told to install a git they already had: a confident wrong answer,
 * which is the failure mode this whole module is supposed to avoid.
 *
 * Two things are pinned here, and they are different kinds of claim.
 *
 * THE PREMISE, measured: a missing cwd really does produce ENOENT and not, say,
 * ENOTDIR. The fix rests entirely on that, and it is a fact about Node and
 * libuv rather than about our code — exactly the sort of borrowed fact that
 * changes under you. If a future runtime distinguishes the two cases at the
 * source, this test says so instead of letting the branch quietly misclassify.
 *
 * THE DECISION, unit-tested against the REAL source: `enoentMessage` is loaded
 * out of `src/main/git.ts` itself, not copied here, because a copy of a rule
 * and the rule agreeing proves only that I can copy.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const GIT_TS = path.join(ROOT, 'src/main/git.ts');

/**
 * Load the real git.ts. Its only non-builtin import is `./fs`, which nothing
 * reached by `enoentMessage` uses, so it is stubbed rather than pulled in.
 */
function loadGitModule() {
  const js = ts.transpileModule(fs.readFileSync(GIT_TS, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  const shim = (id) => (id === './fs' ? { safeJoin: () => null } : require(id));
  new Function('module', 'exports', 'require', js)(mod, mod.exports, shim);
  return mod.exports;
}

const { enoentMessage } = loadGitModule();

test('t743 PREMISE: a missing cwd really does come back as ENOENT, indistinguishable from a missing binary', async () => {
  const gone = path.join(os.tmpdir(), `t743-not-here-${process.pid}`);
  assert.equal(fs.existsSync(gone), false, 'the probe directory must genuinely not exist');

  const err = await new Promise((resolve) => {
    const p = cp.spawn('git', ['--version'], { cwd: gone });
    p.on('error', resolve);
    p.on('spawn', () => { p.kill(); resolve(null); });
  });

  assert.ok(err, 'spawning into a missing cwd must fail, or this whole branch is unreachable');
  assert.equal(err.code, 'ENOENT', `expected ENOENT for a missing cwd, got ${err.code}`);
  assert.match(err.message, /^spawn git ENOENT$/, 'the message names no path — which is the entire problem');
});

test('t743: with cwd gone, the message blames the folder', () => {
  const gone = path.join(os.tmpdir(), `t743-not-here-${process.pid}-b`);
  assert.equal(fs.existsSync(gone), false);
  assert.equal(enoentMessage(gone), 'the repository folder no longer exists');
});

test('t743: with cwd present, the same ENOENT blames git', () => {
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 't743-here-'));
  try {
    assert.equal(enoentMessage(here), 'git is not installed, or not on PATH');
  } finally {
    fs.rmSync(here, { recursive: true, force: true });
  }
});

test('t743 CONTROL: the two causes must not share an answer', () => {
  // The t-740 defect in one line: a rule that ignores cwd returns the same
  // sentence for both, and this is what makes that impossible to reintroduce.
  const here = fs.mkdtempSync(path.join(os.tmpdir(), 't743-ctl-'));
  const gone = path.join(os.tmpdir(), `t743-ctl-gone-${process.pid}`);
  try {
    assert.notEqual(
      enoentMessage(here),
      enoentMessage(gone),
      'a missing binary and a missing folder must not produce the same message'
    );
  } finally {
    fs.rmSync(here, { recursive: true, force: true });
  }
});

test('t743: the decision is made by looking, not by guessing', () => {
  // Compiled, so a comment claiming to check cannot satisfy this (t-733).
  const js = ts.transpileModule(fs.readFileSync(GIT_TS, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, removeComments: true },
  }).outputText;
  const fn = js.slice(js.indexOf('function enoentMessage'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  // TypeScript compiles the named import to `(0, node_fs_1.existsSync)(cwd)`, so the
  // call is matched by its tail rather than by the spelling in the source.
  assert.match(body, /existsSync\)?\(cwd\)/, 'enoentMessage must consult the filesystem for cwd');
  assert.match(body, /the repository folder no longer exists/);
  assert.match(body, /git is not installed, or not on PATH/);
});
