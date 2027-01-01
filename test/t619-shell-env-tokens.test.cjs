'use strict';
/**
 * t-619: a packaged MSPC started from the desktop menu did not pass tokens exported in ~/.bashrc to its agents:
 * pty.ts re-captured only PATH from the login shell. Now the MCP catalog's env names (an explicit allowlist) are
 * re-captured the same fenced, cached way (shellEnv.userShellEnvVars) and only FILL what the app's env lacks.
 * Every token here is a dummy; a fake $SHELL plays the user's login shell, rc-file noise included.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const shellEnv = loadTs('src/main/shellEnv.ts');
const { mcpEnvNames } = loadTs('src/shared/mcpCatalog.ts');
const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

const GH = 'dummy-gh-t619-0001';
const BRAVE = 'dummy brave\nwith a newline';

/** A fake login shell: prints rc noise, exports dummy tokens (and ones NOT on any allowlist), records the script it
 *  was handed and each run, then runs it with bash. Returns readers for that script and the run count. */
function fakeShell(t, { fail = false, garble = false } = {}) {
  // Kelly's gate: every fake shell starts from an empty memo, so a test that reuses a name set still runs its shell.
  shellEnv.resetShellEnvVarsMemoForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t619-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = path.join(dir, 'script.txt');
  const runs = path.join(dir, 'runs.txt');
  const sh = path.join(dir, 'fake-shell');
  fs.writeFileSync(sh, fail ? `#!/bin/sh\necho run >> '${runs}'\nexit 1\n` : [
    '#!/bin/bash',
    `echo run >> '${runs}'`,
    'echo "Restored session: rc noise before"',
    `export GITHUB_PERSONAL_ACCESS_TOKEN='${GH}'`,
    "export BRAVE_API_KEY=$'dummy brave\\nwith a newline'",
    "export T619_UNLISTED_SECRET='never-read'",
    "export AWS_SECRET_ACCESS_KEY='dummy-aws-t619-never-captured'",
    "export T619_EMPTY=''",
    `printf '%s' "$2" > '${seen}'`,
    // garble: a printf that drops the NUL separators (the count no longer matches the names)
    garble ? String.raw`bash -c "$(printf '%s' "$2" | sed 's/\\0//g')"` : 'bash -c "$2"',
    'echo "rc noise after"'
  ].join('\n') + '\n', { mode: 0o755 });
  const prev = process.env.SHELL;
  process.env.SHELL = sh;
  t.after(() => { if (prev === undefined) delete process.env.SHELL; else process.env.SHELL = prev; });
  return {
    script: () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : ''),
    runs: () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0)
  };
}

// t-2138: every test below that runs fakeShell() for real (not the {fail:true}/{garble:true}
// short-circuit paths, which never get far enough to need a real bash) execs a #!/bin/bash
// script via $SHELL -- win32 has no login-shell mechanism to capture, so these are parked to
// the Windows-connector-parity card rather than fixed here ('Windows has no login-shell gap'
// below is the dedicated win32-shaped test for this exact case, and it is not skipped).
const SKIP_T2138 = process.platform === 'win32' && 't-2138: POSIX-only connector transport (unix socket / login shell)';

test('mcpEnvNames: exactly the env names the catalog servers read, sorted, unique, all plain identifiers', () => {
  const names = mcpEnvNames();
  assert.ok(names.includes('GITHUB_PERSONAL_ACCESS_TOKEN') && names.includes('BRAVE_API_KEY'));
  assert.deepEqual(names, [...new Set(names)].sort());
  for (const n of names) assert.match(n, /^[A-Z_][A-Z0-9_]*$/);
});

test('a token exported only in the login shell is read back exactly, through rc noise; spaces and newlines survive', { skip: SKIP_T2138 }, (t) => {
  fakeShell(t);
  const vars = shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'BRAVE_API_KEY']);
  assert.deepEqual(vars, { BRAVE_API_KEY: BRAVE, GITHUB_PERSONAL_ACCESS_TOKEN: GH });
});

test("god's ask: a value with a newline, plus rc noise on stdout before and after, still parses exactly", { skip: SKIP_T2138 }, (t) => {
  const f = fakeShell(t);
  const vars = shellEnv.userShellEnvVars(['BRAVE_API_KEY', 'T619_NL_PROBE']);
  assert.equal(vars.BRAVE_API_KEY, BRAVE, 'the newline is inside the value, not a separator');
  assert.ok(!Object.values(vars).some((v) => /rc noise|Restored session/.test(v)), 'rc-file chatter never reaches a value');
  assert.match(f.script(), /BRAVE_API_KEY/);
});

test("god's ask: a non-catalog secret in the rc (AWS_SECRET_ACCESS_KEY) is NOT captured with the real allowlist", { skip: SKIP_T2138 }, (t) => {
  const f = fakeShell(t);
  const names = mcpEnvNames();
  assert.ok(!names.includes('AWS_SECRET_ACCESS_KEY'), 'not a catalog env name');
  const vars = shellEnv.userShellEnvVars(names);
  assert.ok(!('AWS_SECRET_ACCESS_KEY' in vars));
  assert.ok(Object.keys(vars).every((k) => names.includes(k)), 'only catalog names come back');
  assert.ok(!Object.values(vars).some((v) => v.includes('dummy-aws')));
  assert.equal(f.runs(), 1, 'the shell actually ran (a memo hit would make this test vacuous)');
  assert.doesNotMatch(f.script(), /AWS_SECRET_ACCESS_KEY/, 'the shell is never even asked for it');
});

test('only the allowlisted names are asked for: never the whole env, never a name outside the list', { skip: SKIP_T2138 }, (t) => {
  const f = fakeShell(t);
  const vars = shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'T619_EMPTY']);
  assert.ok(!('T619_UNLISTED_SECRET' in vars));
  const script = f.script();
  assert.match(script, /GITHUB_PERSONAL_ACCESS_TOKEN/);
  assert.doesNotMatch(script, /T619_UNLISTED_SECRET|BRAVE_API_KEY/);
  assert.doesNotMatch(script, /\b(env|printenv|export|set|declare)\b/, 'no whole-environment dump');
  assert.ok(!('T619_EMPTY' in vars), 'an empty value is omitted, not passed on as ""');
});

test('a name that is not a plain identifier never reaches the shell script', { skip: SKIP_T2138 }, (t) => {
  const f = fakeShell(t);
  const vars = shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'A;touch /tmp/x', '$(id)', 'lower_case', 'T619-DASH']);
  assert.deepEqual(Object.keys(vars), ['GITHUB_PERSONAL_ACCESS_TOKEN']);
  assert.doesNotMatch(f.script(), /touch|\$\(id\)|lower_case|T619-DASH/);
});

test('unset names are omitted; a failing shell gives {} (fail closed)', (t) => {
  fakeShell(t);
  assert.deepEqual(shellEnv.userShellEnvVars(['T619_NEVER_SET_1', 'T619_NEVER_SET_2']), {});
  assert.deepEqual(shellEnv.userShellEnvVars([]), {});
});

test("Kelly's gate: a failing shell runs ONCE per session; its {} is memoised, so no later spawn blocks on it", { skip: SKIP_T2138 }, (t) => {
  const f = fakeShell(t, { fail: true });
  assert.deepEqual(shellEnv.userShellEnvVars(['T619_FAIL_ONLY']), {});
  assert.deepEqual(shellEnv.userShellEnvVars(['T619_FAIL_ONLY']), {});
  assert.equal(f.runs(), 1, 'one login shell for two spawns, not one per spawn');
  shellEnv.resetShellEnvVarsMemoForTests();
  assert.deepEqual(shellEnv.userShellEnvVars(['T619_FAIL_ONLY']), {});
  assert.equal(f.runs(), 2, 'the memo is what held it (captureFromLoginShell still retries a failure): a reset runs the shell again');
});

test('a caller cannot poison the memo: every call gets its own copy', { skip: SKIP_T2138 }, (t) => {
  fakeShell(t);
  const first = shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'T619_COPY_PROBE']);
  first.GITHUB_PERSONAL_ACCESS_TOKEN = 'edited';
  assert.equal(shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'T619_COPY_PROBE']).GITHUB_PERSONAL_ACCESS_TOKEN, GH);
});

test('a shell whose printf drops the NUL separators (an unexpected count) gives {}, never a garbled token', (t) => {
  fakeShell(t, { garble: true });
  assert.deepEqual(shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'BRAVE_API_KEY', 'T619_GARBLE_PROBE']), {});
});

test('the values are never logged', (t) => {
  fakeShell(t);
  const said = [];
  const spies = ['log', 'warn', 'error', 'info', 'debug'].map((k) => {
    const orig = console[k];
    console[k] = (...a) => { said.push(a.join(' ')); };
    return () => { console[k] = orig; };
  });
  try { shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'BRAVE_API_KEY', 'T619_LOG_PROBE']); } finally { spies.forEach((r) => r()); }
  assert.ok(!said.some((s) => s.includes('dummy')), 'no dummy token in any console output');
});

test('Windows has no login-shell gap: {} without running a shell', (t) => {
  const f = fakeShell(t);
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { assert.deepEqual(shellEnv.userShellEnvVars(['GITHUB_PERSONAL_ACCESS_TOKEN', 'T619_WIN_PROBE']), {}); } finally { Object.defineProperty(process, 'platform', desc); }
  assert.equal(f.script(), '', 'the shell never ran');
});

test('precedence at the spawn: per-agent env > the app\'s own env > the login-shell capture', () => {
  const K = 'GITHUB_PERSONAL_ACCESS_TOKEN';
  const shellVars = { [K]: 'dummy-from-shell' };
  assert.equal(buildPtyEnv({ ...shellVars }, '/bin', undefined, 'linux')[K], 'dummy-from-shell', 'fills a name the app lacks');
  assert.equal(buildPtyEnv({ ...shellVars, ...{ [K]: 'dummy-inherited' } }, '/bin', undefined, 'linux')[K], 'dummy-inherited');
  assert.equal(buildPtyEnv({ ...shellVars, ...{ [K]: 'dummy-inherited' } }, '/bin', { [K]: 'dummy-agent' }, 'linux')[K], 'dummy-agent');
});

test('the wiring: every pty spawn captures the catalog names and passes them UNDER the app env; nothing logs them', () => {
  const pty = code('src/main/pty.ts');
  assert.match(pty, /const shellVars = userShellEnvVars\(mcpEnvNames\(\)\);/);
  // t-2133 (round 3): buildPtyEnv grew a 5th `unsetEnv`-forwarding argument -- widened to
  // match the new call while still pinning the shellVars-under-app-env ordering this test
  // is actually about.
  assert.match(pty, /env: buildPtyEnv\(\{ \.\.\.shellVars, \.\.\.process\.env \}, userPath, opts\.env, undefined, opts\.unsetEnv\)/);
  assert.equal(pty.split('shellVars').length - 1, 2, 'computed once, used once: never logged or stored');
  assert.doesNotMatch(code('src/main/shellEnv.ts'), /console\.[a-z]+\([^)]*(vars|values)/);
});
