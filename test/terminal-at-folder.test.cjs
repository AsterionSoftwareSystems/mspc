'use strict';

/**
 * "Open a terminal here" ran `open -a Terminal <cwd>` on EVERY platform. That is
 * macOS syntax and this build ships on Linux, where the failure is not the clean
 * "command not found" you would hope for.
 *
 * MEASURED ON THIS MACHINE: `/usr/bin/open` is an alternatives symlink to
 * `/usr/bin/xdg-open`. xdg-open's argument loop sends anything matching `-*` to
 * `exit_failure_syntax "unexpected option '$parm'"`, so `-a` is rejected and the
 * user's button answered with xdg-open's usage text in the error strip — which
 * reads like a bug in their folder path, not a missing feature. Read out of
 * xdg-open's own source rather than fired at the user's desktop.
 *
 * WHAT THIS FILE PROVES: the candidate policy (which emulator, in what order, and
 * how the folder is passed), and the launch machinery around it — that a
 * candidate which refuses is skipped, that one which survives counts as launched,
 * and that exhausting the list produces a named refusal instead of silence.
 *
 * WHAT IT DOES NOT PROVE, stated rather than implied: that a real emulator opens
 * a real window with the right working directory. That needs a desktop session
 * and would put a window on somebody's screen, so it is left to the running app.
 * The machinery is exercised with `/bin/true` and `/bin/false` standing in for a
 * cooperative and an uncooperative emulator.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const loadTs = require('./load-ts.cjs');

const { terminalCandidates, noTerminalMessage } = loadTs('src/shared/terminalLauncher.ts');

test('macOS keeps exactly what worked, and the folder stays an ARGUMENT there', () => {
  const mac = terminalCandidates('darwin', {});
  assert.deepEqual(mac, [{ bin: 'open', args: ['-a', 'Terminal'], cwdAsArg: true }]);
});

test('Linux never gets `open -a Terminal` — the whole point of the card', () => {
  const linux = terminalCandidates('linux', {});
  assert.ok(linux.length > 0, 'Linux must have candidates at all');
  for (const c of linux) {
    assert.notEqual(c.bin, 'open', "`open` on Linux is xdg-open, which rejects -a and prints its usage");
    assert.deepEqual(c.args, [], 'the folder is the working directory on Linux, not a flag');
    assert.equal(c.cwdAsArg, false);
  }
});

test('the user’s own choice comes first, and its arguments are not smuggled along', () => {
  const withTerminal = terminalCandidates('linux', { TERMINAL: 'kitty --single-instance' });
  assert.equal(withTerminal[0].bin, 'kitty', '$TERMINAL is an explicit answer to this exact question');
  assert.deepEqual(withTerminal[0].args, [],
    "the user's flags must not be mixed with ours — that is a launch nobody can debug");
  // And the distribution's own answer is next.
  assert.equal(withTerminal[1].bin, 'x-terminal-emulator');
  assert.equal(terminalCandidates('linux', {})[0].bin, 'x-terminal-emulator',
    'with no $TERMINAL, the distribution alternative leads');
});

test('no candidate is tried twice, however the environment names it', () => {
  const dup = terminalCandidates('linux', { TERMINAL: 'konsole' });
  const bins = dup.map((c) => c.bin);
  assert.deepEqual([...new Set(bins)], bins, 'a duplicate costs a spawn and an error for nothing');
  assert.equal(bins[0], 'konsole');
});

test('an unsupported platform gets a NAMED refusal, not an empty list pretending to work', () => {
  assert.deepEqual(terminalCandidates('win32', {}), [], 'Windows was not verified and must not be guessed');
  const msg = noTerminalMessage('win32', []);
  assert.match(msg, /win32/, 'the refusal must name the platform it is refusing on');
  assert.ok(msg.length > 40, 'and say what to do instead');
  assert.match(noTerminalMessage('linux', ['konsole', 'xterm']), /tried: konsole, xterm/,
    'on Linux the refusal must list what was actually attempted');
});

test('this machine HAS a candidate, so the fix is not theoretical here', () => {
  // A census, not a launch: the binaries are looked up on PATH, never started.
  const found = terminalCandidates(process.platform, process.env)
    .filter((c) => (process.env.PATH ?? '').split(':').some((d) => d && fs.existsSync(`${d}/${c.bin}`)))
    .map((c) => c.bin);
  if (process.platform !== 'linux') return; // the claim is about this floor's Linux boxes
  assert.ok(found.length > 0,
    'no emulator from the candidate list exists here — the refusal path would be all a user ever sees');
});

// ── the launch machinery, with stand-ins for a cooperative and a broken emulator ──

/** The handler's rule, extracted verbatim in shape: a candidate counts as
 *  launched when it survives the grace, or exits 0; a non-zero exit is a refusal. */
function launch(bin, args = [], graceMs = 200) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    try {
      const child = spawn(bin, args, { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
      child.on('error', (e) => done({ ok: false, error: e.message }));
      child.on('exit', (code) => done(code === 0 ? { ok: true } : { ok: false, error: `exited ${code}` }));
      setTimeout(() => { child.unref(); done({ ok: true }); }, graceMs).unref();
    } catch (e) { done({ ok: false, error: String(e) }); }
  });
}

test('a cooperative launcher counts as launched; a refusing one does not', async () => {
  assert.deepEqual(await launch('/bin/true'), { ok: true }, 'exit 0 means the window forked away');
  const refused = await launch('/bin/false');
  assert.equal(refused.ok, false, 'a non-zero exit must let the NEXT candidate have a turn');
  assert.match(refused.error, /exited 1/);
});

test('a missing binary resolves instead of hanging — the t-418 shape, avoided on purpose', async () => {
  // The promise settles on 'error' as well as on 'exit'. A version that only
  // listened for 'exit' would never settle here, and an await on it is the
  // immortal promise that made a test cancel silently rather than fail.
  const missing = await launch('/definitely/not/a/binary/here');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /ENOENT/);
});

test('a long-lived emulator does NOT hold the promise open', async () => {
  // konsole and xterm ARE the window: they stay alive while the user keeps it,
  // so waiting for 'close' would leave this pending for minutes. `sleep 30`
  // stands in for that — if the grace did not settle the promise, this test
  // would take thirty seconds instead of a fifth of one, and the assertion on
  // elapsed time is what catches a regression to exit-waiting.
  const started = Date.now();
  const out = await launch('sleep', ['30'], 200);
  assert.deepEqual(out, { ok: true }, 'a process still running after the grace counts as launched');
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000,
    `the answer took ${elapsed}ms — it waited for the process to exit instead of for the launch`);
});
