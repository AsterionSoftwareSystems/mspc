'use strict';

/**
 * WHAT THIS PIN PROVES, AND WHERE IT STOPS.
 *
 * It proves the assertions RAN -- not merely that they appear in the source --
 * unless the probed file sabotages the instrumentation itself. Measured, not
 * assumed: a file that calls process.removeAllListeners('exit') and then writes
 * its own proof.json passes green with assertions=999. That takes deliberate
 * sabotage inside this repo's own test suite, and this pin exists to make a
 * REVERT visible, not to resist someone who already has commit access here.
 * Said as scope, not as an excuse.
 *
 * A forging exit listener is one instance of exactly that: what defeats a forged
 * proof is ORDER, not the token, and order only reaches a forge written while the
 * script runs -- a child that writes proof.json from its own process.on('exit')
 * registers after the preload and wins. Read the exit handler in
 * helpers/assertion-proof-preload.cjs before changing either one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const preload = path.join(__dirname, 'helpers', 'assertion-proof-preload.cjs');
class InstrumentationUnavailable extends Error {}
function withInstrumentation(t, run) {
  try { run(); } catch (error) {
    if (!(error instanceof InstrumentationUnavailable) || process.env.T723_REQUIRE_PROOF === '1') throw error;
    t.skip(`cannot instrument child: ${error.message}`);
  }
}

function importsNodeTest(source) {
  const ast = ts.createSourceFile('test.cjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let found = false;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'require' && node.arguments[0]?.text === 'node:test') found = true;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}
function probe(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't723-proof-'));
  const token = crypto.randomUUID();
  const proofPath = path.join(dir, 'proof.json');
  try {
    const env = { ...process.env, T723_PROOF_PATH: proofPath, T723_PROOF_TOKEN: token };
    // This child is a standalone script, not a nested node:test worker.
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--require', preload, file], {
      cwd: path.join(__dirname, '..'), env, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024
    });
    // EPERM can coexist with status=0 in a sandbox, and a genuine EACCES arrives
    // with status=null: never accept status alone. Both codes are load-bearing and neither is the redundant one: a
    // SIMULATED failure is typically injected as EPERM, while the genuine case
    // measured on Linux -- a node binary that loses +x mid-run -- arrives as
    // EACCES. Deleting either branch narrows the only path to a named skip.
    // Only explicit inability to spawn permits a named non-authoritative skip.
    if (['EPERM', 'EACCES'].includes(result.error?.code)) throw new InstrumentationUnavailable(result.error.message);
    assert.ifError(result.error);
    assert.equal(result.signal, null, `${file}: killed by ${result.signal}`);
    assert.equal(result.status, 0, `${file}: child failed\n${result.stdout}\n${result.stderr}`);
    assert.ok(fs.existsSync(proofPath), `${file}: no execution proof`);
    const proof = JSON.parse(fs.readFileSync(proofPath, 'utf8'));
    // The token only rules out a proof file left by a different run; the child
    // holds it in its env, so it cannot stop a forge. Order stops a forge written
    // while the script runs, but not one written from a later-registered exit
    // listener -- see the exit handler in the preload.
    assert.equal(proof.token, token, `${file}: wrong execution proof`);
    assert.equal(proof.code, 0, `${file}: nonzero proof exit`);
    return proof;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function meaningful(proof) {
  return proof.assertions > 0 || (proof.skipped > 0 && proof.active === 0);
}
const linux = { skip: process.platform !== 'linux' ? 'pins the Linux early-exit regression; other platforms not probed' : false };

test('t723: discovery inspects require calls, not comments or test() spellings', () => {
  assert.equal(importsNodeTest('// require("node:test")\nfunction test() {}'), false);
  assert.equal(importsNodeTest('const { test: check } = require("node:test");'), true);
});

test('t723: zero-assertion exits and unreachable assertions are not evidence', linux, t => withInstrumentation(t, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't723-controls-'));
  try {
    const cases = [
      ['empty', 'process.exit(0);', false],
      ['unreachable', 'const a=require("node:assert"); process.exit(0); a.ok(true);', false],
      ['bound-only', 'const a=require("node:assert"); a.ok.bind(null);', false],
      ['custom', 'const a=require("node:assert/strict"); function test(f){f()} test(()=>a.equal(1,1));', true],
      ['skip', 'require("node:test")("not applicable",{skip:"platform"},()=>{});', true],
      ['empty-registered', 'require("node:test")("empty",()=>{});', false]
    ];
    for (const [name, source, expected] of cases) {
      const file = path.join(dir, name + '.cjs'); fs.writeFileSync(file, source);
      assert.equal(meaningful(probe(file)), expected, name);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('t723: Linux standalone helpers assert, and quit-sweep asserts or explicitly skips', linux, t => withInstrumentation(t, () => {
  // No frozen helper names/count. A new node:assert-based standalone helper is
  // discovered and checked automatically. This is not a semantic audit of every
  // registered test or arbitrary third-party assertion library.
  const files = fs.readdirSync(__dirname).filter(name => name.endsWith('.test.cjs')).sort();
  const selected = files.filter(name => name === 'quit-sweep.electron.test.cjs' ||
    !importsNodeTest(fs.readFileSync(path.join(__dirname, name), 'utf8')));
  assert.ok(selected.includes('quit-sweep.electron.test.cjs'));
  for (const name of selected) {
    const proof = probe(path.join(__dirname, name));
    t.diagnostic(`${name}: assertions=${proof.assertions} skipped=${proof.skipped} active=${proof.active}`);
    assert.ok(meaningful(proof), `${name}: exited successfully without an executed node:assert call or an explicit skip`);
  }
}));
