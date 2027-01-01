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
// t-590: main builds the refusal with its own translator; English until the renderer says otherwise.
const { mainT } = loadTs('src/main/i18n.ts');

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

test('a genuinely unsupported platform gets a NAMED refusal, not an empty list pretending to work', () => {
  assert.deepEqual(terminalCandidates('freebsd', {}), [], 'an unverified platform must not be guessed');
  const msg = noTerminalMessage('freebsd', [], mainT);
  assert.match(msg, /freebsd/, 'the refusal must name the platform it is refusing on');
  assert.ok(msg.length > 40, 'and say what to do instead');
  assert.match(noTerminalMessage('linux', ['konsole', 'xterm'], mainT), /tried: konsole, xterm/,
    'on Linux the refusal must list what was actually attempted');
});

// ── Windows (t-563a) ──────────────────────────────────────────────────────────

test('Windows offers Windows Terminal, then PowerShell, then Command Prompt', () => {
  const win = terminalCandidates('win32', {}); // no `which` → the full ordered list
  assert.deepEqual(win.map((c) => c.bin), ['wt', 'powershell', 'cmd'],
    'preference order: wt, then powershell, then cmd');
});

test('Windows passes the folder SAFELY: wt gets it as a discrete -d argument; PowerShell/cmd inherit it as the cwd', () => {
  const [wt, ps, cmd] = terminalCandidates('win32', {});
  // wt: the folder is a discrete argv element after -d, handed to a non-shell binary.
  assert.deepEqual(wt, { bin: 'wt', args: ['-d'], cwdAsArg: true });
  // powershell / cmd: folder is the spawn's working directory, NEVER on a command
  // line — so cmd.exe's own &|<>^ re-parser never sees the untrusted path.
  assert.deepEqual(ps, { bin: 'powershell', args: [], cwdAsArg: false });
  assert.deepEqual(cmd, { bin: 'cmd', args: [], cwdAsArg: false });
  // No Windows candidate carries the folder inside a shell-command string, and
  // none uses `cmd /K cd /d <dir>` (which would put the path into cmd's parser).
  for (const c of terminalCandidates('win32', {})) {
    for (const a of c.args) {
      assert.ok(!/[&|<>^]/.test(a), `arg ${JSON.stringify(a)} must carry no shell metacharacters`);
      assert.ok(!/\bcd\b/.test(a), 'no candidate runs `cd <dir>` with the path on the command line');
    }
  }
});

test('Windows selection follows a fake which/exists — wt present / only PowerShell / only cmd', () => {
  const only = (...present) => (bin) => present.includes(bin);
  assert.deepEqual(terminalCandidates('win32', {}, only('wt', 'powershell', 'cmd')).map((c) => c.bin),
    ['wt', 'powershell', 'cmd'], 'all present → the full order');
  assert.deepEqual(terminalCandidates('win32', {}, only('wt')).map((c) => c.bin), ['wt'],
    'wt present → wt leads (and is the only one here)');
  assert.deepEqual(terminalCandidates('win32', {}, only('powershell')).map((c) => c.bin), ['powershell'],
    'only PowerShell installed');
  assert.deepEqual(terminalCandidates('win32', {}, only('cmd')).map((c) => c.bin), ['cmd'],
    'only Command Prompt — the guaranteed last resort');
  assert.deepEqual(terminalCandidates('win32', {}, only('powershell', 'cmd')).map((c) => c.bin),
    ['powershell', 'cmd'], 'no wt → PowerShell leads, cmd behind it');
  assert.deepEqual(terminalCandidates('win32', {}, () => false), [],
    'nothing present → empty, and the handler shows the named refusal');
});

test('a path with spaces, quotes, non-ASCII and shell metacharacters is never interpreted — it is a discrete arg or the cwd', () => {
  // The launch handler builds the invocation as `cwdAsArg ? [...args, cwd] : args`
  // and passes `cwd` as the spawn working directory otherwise (asserted against
  // the real handler source below). Apply that same rule to a hostile path and
  // prove it lands as ONE opaque argv element (wt) or the cwd (ps/cmd) — never
  // concatenated into a string any shell would parse.
  const hostile = 'C:\\Users\\a b\\proj" & calc.exe & "x\\日本語\\$(whoami)';
  for (const c of terminalCandidates('win32', {})) {
    if (c.cwdAsArg) {
      const argv = [...c.args, hostile]; // exactly what the handler spawns
      assert.equal(argv[argv.length - 1], hostile, 'the path is ONE trailing argv element, verbatim');
      assert.equal(argv.filter((a) => a === hostile).length, 1, 'appears once, unsplit');
      // it is never fused onto another token (which is how metacharacters escape)
      assert.ok(!argv.some((a) => a !== hostile && a.includes(hostile)), 'never concatenated into another arg');
    } else {
      // folder is the spawn cwd; the args the handler runs carry no trace of it
      assert.ok(!c.args.some((a) => a.includes('calc') || a.includes('whoami')),
        'cwd-inherit candidates keep the path out of argv entirely');
    }
  }
});

test('the launch handler passes the untrusted folder as a discrete argv element or the spawn cwd — never through a shell', () => {
  const path = require('node:path');
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const h = indexSrc.slice(indexSrc.indexOf("ipcMain.handle('terminal:openAtFolder'"));
  const body = h.slice(0, h.indexOf('\n});') + 4);
  // folder appended as a discrete arg when cwdAsArg, else it IS the spawn cwd
  assert.match(body, /const args = candidate\.cwdAsArg \? \[\.\.\.candidate\.args, cwd\] : candidate\.args;/);
  assert.match(body, /cwd: candidate\.cwdAsArg \? undefined : cwd/);
  // spawned as (file, argv-array, options) with NO shell — so nothing re-parses the path
  assert.match(body, /spawn\(resolved, args, \{/);
  assert.ok(!/shell:\s*true/.test(body), 'the launch must NOT use a shell (that would re-parse the untrusted path)');
});

test('Windows refusal, when it happens, names what was tried', () => {
  assert.match(noTerminalMessage('win32', ['wt', 'powershell', 'cmd'], mainT), /tried: wt, powershell, cmd/);
  assert.ok(noTerminalMessage('win32', [], mainT).length > 40, 'and the empty case still says something useful');
});

test('macOS and Linux ignore the Windows `which` argument — behaviour is byte-identical', () => {
  const never = () => false;
  assert.deepEqual(terminalCandidates('darwin', {}, never), terminalCandidates('darwin', {}),
    'darwin must not be affected by the win32-only which');
  assert.deepEqual(terminalCandidates('linux', { TERMINAL: 'kitty' }, never),
    terminalCandidates('linux', { TERMINAL: 'kitty' }),
    'linux must not be affected by the win32-only which');
});

test('this machine HAS a candidate, so the fix is not theoretical here', (t) => {
  // A census, not a launch: the binaries are looked up on PATH, never started.
  if (process.platform !== 'linux') return; // the claim is about this floor's Linux boxes
  // The hosted ubuntu-latest runner is headless and ships none of the candidates (Jim, t-2154):
  // this is a property of this floor's own Linux boxes, not something CI can be made to have.
  if (process.env.CI) return t.skip('headless runner: no terminal emulator installed');
  const found = terminalCandidates(process.platform, process.env)
    .filter((c) => (process.env.PATH ?? '').split(':').some((d) => d && fs.existsSync(`${d}/${c.bin}`)))
    .map((c) => c.bin);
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
  // /bin/true and /bin/false don't exist on win32 (t-2154); node itself, exiting 0 or 1, is a
  // portable stand-in available on every platform this test runs on, with no shell involved.
  // Node's own startup (V8 init) is slower than a tiny native binary, so give it a grace long
  // enough to actually exit and not just hit launch()'s own timeout -- this test has no timing
  // assertion of its own, unlike the long-lived-emulator test below.
  const exitWith = (code) => [process.execPath, ['-e', `process.exit(${code})`]];
  const [trueBin, trueArgs] = exitWith(0);
  const [falseBin, falseArgs] = exitWith(1);
  assert.deepEqual(await launch(trueBin, trueArgs, 3000), { ok: true }, 'exit 0 means the window forked away');
  const refused = await launch(falseBin, falseArgs, 3000);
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
