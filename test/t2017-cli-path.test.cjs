'use strict';
// t-2017 (Steady Monitor BUG 2): a CLI installed while MSPC runs must be FOUND, the installer must
// never loop, the PowerShell download must not crawl, and a CLI that is not signed in must say so.
// Every case EXECUTES the real code: winPath's ladder with fake where/reg/fs, the real
// shellEnv.resolveCommand and PtyManager under a win32 platform, the real script builder, the
// real LoginWatch fed through PtyManager's own onData wiring, and the real index.ts handler
// lifted by the AST.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const W = loadTs('src/main/winPath.ts');
const L = loadTs('src/main/loginRequired.ts');
const { buildMissingCliScript, InstallOncePerSession } = loadTs('src/main/cliInstall.ts');
const { installInfoForProvider } = loadTs('src/shared/agentProvider.ts');

const HKCU_OUT = (value) => `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    ${value}\r\n\r\n`;
const HKLM_OUT = (value) => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    Path    REG_EXPAND_SZ    ${value}\r\n\r\n`;

/** A fake Windows: `where` searches env.PATH (as the real one does, at call time) over `files`;
 *  `reg` answers from `registry`. Records every call so a test can say what ran. */
function fakeWin({ path: startPath, files, registry = {}, env = {} }) {
  const calls = [];
  const deps = {
    env: { PATH: startPath, USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ...env },
    exists: (p) => files.has(p),
    run: (file, args) => {
      calls.push([file, ...args]);
      if (file === 'where') {
        const hits = deps.env.PATH.split(';').filter(Boolean)
          .flatMap((d) => ['.exe', '.cmd'].map((e) => `${d}\\${args[0]}${e}`)).filter((p) => files.has(p));
        return { status: hits.length ? 0 : 1, stdout: hits.join('\r\n') };
      }
      if (file === 'reg') {
        const out = args[1].startsWith('HKCU') ? registry.user : registry.machine;
        return out === undefined ? { status: 1, stdout: '' } : { status: 0, stdout: args[1].startsWith('HKCU') ? HKCU_OUT(out) : HKLM_OUT(out) };
      }
      return { status: null, stdout: '' };
    }
  };
  return { deps, calls };
}

/* ───────────── (a) the PATH refresh ───────────── */

test('t-2017 (a) THE CASE: installed after launch into a dir only the REGISTRY Path knows → found, and PATH is refreshed', () => {
  const { deps, calls } = fakeWin({
    path: 'C:\\Windows\\system32;C:\\Windows',
    files: new Set(['D:\\tools\\kimi\\kimi.exe']),
    registry: { machine: '%SystemRoot%\\system32;%SystemRoot%', user: 'D:\\tools\\kimi;%USERPROFILE%\\.local\\bin' },
    env: { SystemRoot: 'C:\\Windows' }
  });
  const r = W.resolveWinCommand('kimi', deps);
  assert.deepEqual(r, { path: 'D:\\tools\\kimi\\kimi.exe', found: true, refreshed: true });
  assert.equal(deps.env.PATH, 'C:\\Windows\\system32;C:\\Windows;D:\\tools\\kimi;C:\\Users\\u\\.local\\bin',
    'current entries first, new ones appended, %VARS% expanded, the duplicate system32 not repeated');
  assert.deepEqual(calls.map((c) => c[0]), ['where', 'reg', 'reg', 'where'], 'where → registry → where again');
});

test('t-2017 (a) one change from the case: the registry does NOT have the dir → not found (the empty case)', () => {
  const { deps } = fakeWin({ path: 'C:\\Windows', files: new Set(['D:\\tools\\kimi\\kimi.exe']), registry: { machine: 'C:\\Windows', user: '' } });
  assert.deepEqual(W.resolveWinCommand('kimi', deps), { path: 'kimi', found: false, refreshed: false });
  assert.equal(deps.env.PATH, 'C:\\Windows', 'nothing new → PATH untouched');
});

test('t-2017 (a) a hit on the first `where` never touches the registry', () => {
  const { deps, calls } = fakeWin({ path: 'C:\\npm', files: new Set(['C:\\npm\\kimi.cmd']), registry: { user: 'D:\\x' } });
  assert.equal(W.resolveWinCommand('kimi', deps).path, 'C:\\npm\\kimi.cmd');
  assert.deepEqual(calls.map((c) => c[0]), ['where']);
});

test('t-2017 (a) known dirs: Kimi\'s own %USERPROFILE%\\.kimi-code\\bin is found even with reg.exe failing', () => {
  for (const [file, label] of [
    ['C:\\Users\\u\\.kimi-code\\bin\\kimi.exe', '.kimi-code\\bin'],
    ['C:\\Users\\u\\AppData\\Roaming\\npm\\kimi.cmd', '%APPDATA%\\npm'],
    ['C:\\Users\\u\\.local\\bin\\kimi.exe', '~\\.local\\bin']
  ]) {
    const { deps } = fakeWin({ path: 'C:\\Windows', files: new Set([file]) });
    assert.deepEqual(W.resolveWinCommand('kimi', deps), { path: file, found: true, refreshed: false }, label);
  }
});

test('t-2017 (a) an extensionless `where` hit is skipped (not CreateProcess-runnable)', () => {
  const deps = { env: { PATH: 'C:\\npm' }, exists: () => true,
    run: (f) => (f === 'where' ? { status: 0, stdout: 'C:\\npm\\kimi\r\nC:\\npm\\kimi.cmd' } : { status: 1, stdout: '' }) };
  assert.equal(W.resolveWinCommand('kimi', deps).path, 'C:\\npm\\kimi.cmd');
});

test('t-2017 (a) registry parsing: REG_SZ and REG_EXPAND_SZ, case-insensitive vars, unknown vars kept', () => {
  assert.equal(W.parseRegPath(HKCU_OUT('C:\\a;C:\\b')), 'C:\\a;C:\\b');
  assert.equal(W.parseRegPath('\r\n    Path    REG_SZ    C:\\x\r\n'), 'C:\\x');
  assert.equal(W.parseRegPath('ERROR: The system was unable to find the specified registry key or value.'), null);
  assert.equal(W.expandWinVars('%userprofile%\\b;%NOPE%\\c', { USERPROFILE: 'C:\\U' }), 'C:\\U\\b;%NOPE%\\c');
  assert.equal(W.mergeWinPath('C:\\A\\;c:\\b', ['C:\\a', 'C:\\B\\', '', 'D:\\new']), 'C:\\A\\;c:\\b;D:\\new');
});

/** Run `fn` with process.platform = win32 and the given env overrides, then restore both. */
function asWin32(envOverrides, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  const saved = {};
  for (const k of Object.keys(envOverrides)) { saved[k] = process.env[k]; process.env[k] = envOverrides[k]; }
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally {
    Object.defineProperty(process, 'platform', desc);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('t-2017 (a) the REAL resolvers (shellEnv.resolveCommand and PtyManager) use the ladder on win32', (t) => {
  // On this OS `where`/`reg` do not exist, so only the known-dir rung can hit — which is exactly
  // what proves both resolvers now include .kimi-code\bin. The candidate is a real file whose NAME
  // carries the Windows backslashes, since that is the literal string the code asks existsSync for.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2017-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'h');
  const exe = `${home}\\.kimi-code\\bin\\kimi.exe`;
  // On real win32 this backslash string is a real nested path, needing real parent dirs; on
  // POSIX (where this suite also runs) the backslashes are just literal filename characters,
  // so `exe` is one flat file directly under `dir` and no directory creation is needed (t-2154).
  if (process.platform === 'win32') fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, '');
  const { resolveCommand } = loadTs('src/main/shellEnv.ts');
  const { PtyManager } = loadTs('src/main/pty.ts');
  const env = { USERPROFILE: home, APPDATA: path.join(dir, 'none'), LOCALAPPDATA: path.join(dir, 'none') };
  assert.equal(asWin32(env, () => resolveCommand('kimi')), exe, 'shellEnv.resolveCommand');
  assert.equal(asWin32(env, () => new PtyManager().commandPath('kimi')), exe, 'PtyManager (the pre-spawn check)');
  fs.rmSync(exe);
  assert.equal(asWin32(env, () => new PtyManager().isCommandAvailable('kimi')), false, 'gone → missing again');
});

/* ───────────── (b) the installer guard ───────────── */

test('t-2017 (b) the installer runs ONCE per engine per session; the second miss shows the command and runs nothing', () => {
  const guard = new InstallOncePerSession();
  assert.equal(guard.hasRun('kimi'), false);
  const first = buildMissingCliScript('kimi', 'kimi', true, 'win32', null, guard.hasRun('kimi'));
  const cmd = installInfoForProvider('kimi', 'win32').nativeCommand;
  assert.ok(first.split(' & ').includes(cmd), 'the first miss RUNS the installer');
  guard.markRun('kimi');
  const second = buildMissingCliScript('kimi', 'kimi', true, 'win32', null, guard.hasRun('kimi'));
  assert.ok(!second.split(' & ').includes(cmd), 'the second miss does NOT run it');
  assert.match(second, /already ran once in this session/);
  assert.match(second, /restart MSPC/);
  assert.ok(second.includes(`echo     ${cmd}`), 'but shows it, to run by hand');
  assert.equal(guard.hasRun('claude'), false, 'per ENGINE: another engine still gets its one run');
  const posix = buildMissingCliScript('kimi', 'kimi', true, 'linux', null, true);
  assert.ok(!posix.split('\n').includes(installInfoForProvider('kimi', 'linux').nativeCommand), 'POSIX too');
});

test('t-2017 (b) index.ts: the guard is consulted before the installer PTY and marked only when one actually runs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  const text = sf.getFullText();
  const has = text.indexOf('const alreadyRan = installsThisSession.hasRun(provider);');
  // kevin/675-int (t-2016+t-2017 integration): npmAvailable is now the lazy-memoized function
  // t-2016 (N1) introduced; every call site — this one included — calls it, npmAvailable().
  const build = text.indexOf('buildMissingCliScript(bin, provider, npmAvailable(), process.platform, nodeInstaller, alreadyRan)');
  const arm = text.indexOf('if (res.ok && rung.command && !alreadyRan) {\n        installsThisSession.markRun(provider);');
  assert.ok(has > 0 && build > has && arm > build, 'hasRun → build(alreadyRan) → markRun only on a real run');
});

/* ───────────── (c) the silent PowerShell download ───────────── */

test('t-2017 (c) both PowerShell installers silence the progress bar, and stay cmd-safe (no double quotes)', () => {
  for (const id of ['kimi', 'claude']) {
    const cmd = installInfoForProvider(id, 'win32').nativeCommand;
    assert.match(cmd, /^powershell -NoProfile -c \$ProgressPreference='SilentlyContinue'; irm https:\/\/\S+\/install\.ps1 \^\| iex$/, id);
    assert.ok(!cmd.includes('"'), `${id}: the script is wrapped in cmd /d /s /c "…"`);
  }
});

/* ───────────── (d) not signed in ───────────── */

test('t-2017 (d) the detector: Kimi\'s and Claude\'s own wording, through ANSI; ordinary text is not flagged', () => {
  assert.equal(L.loginRequiredIn('\x1b[31mNo model configured.\x1b[0m Run kimi and use /login'), true);
  assert.equal(L.loginRequiredIn('Invalid API key · Please run /login'), true);
  assert.equal(L.loginRequiredIn('Not logged in · Please run /login'), true);
  assert.equal(L.loginRequiredIn('router.post("/login", handler) // the login route'), false);
  assert.equal(L.loginRequiredIn('model configured: kimi-k2'), false);
});

test('t-2017 (d) the watch: once per session, across a chunk split, and only within the startup window', () => {
  const w = new L.LoginWatch();
  assert.equal(w.feed('No model con'), false);
  assert.equal(w.feed('figured. Run kimi and use /login'), true, 'split across two chunks');
  assert.equal(w.feed('No model configured'), false, 'once');
  const late = new L.LoginWatch();
  late.feed('x'.repeat(L.LOGIN_WATCH_BYTES));
  assert.equal(late.feed('No model configured'), false, 'past the startup window: an agent quoting it is not flagged');
  const edge = new L.LoginWatch();
  edge.feed('x'.repeat(L.LOGIN_WATCH_BYTES - 5));
  assert.equal(edge.feed('.... No model configured'), false, 'ONE chunk crossing the window: only its first 5 bytes are read');
  assert.equal(L.loginCommandFor('kimi'), '`kimi login`');
});

test('t-2017 (d) PtyManager feeds the REAL onData into the watch and calls the handler once', () => {
  const { PtyManager } = loadTs('src/main/pty.ts');
  const mgr = new PtyManager();
  const told = [];
  mgr.setLoginRequiredHandler((id) => told.push(id));
  let onData = null;
  const proc = { onData: (cb) => { onData = cb; }, onExit: () => {}, pid: 1 };
  const session = { id: 'p1', proc, cwd: '/', command: 'kimi', owner: null, tail: '' };
  mgr['sessions'].set('p1', session);
  mgr['attachProc'](session, proc, { id: 'p1' });
  onData('Welcome\r\n');
  onData('\x1b[1mNo model configured\x1b[0m. Run kimi and use /login\r\n');
  onData('No model configured\r\n');
  assert.deepEqual(told, ['p1']);
});

test('t-2017 (d) index.ts handler: badges the agent with the sign-in command, through markDegraded', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  let handler = null;
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'setLoginRequiredHandler') handler = n.arguments[0];
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(handler, 'ptyManager.setLoginRequiredHandler(...) not found by AST');
  const js = ts.transpileModule(`const h = ${handler.getText(sf)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const marked = []; const logs = [];
  const h = new Function('scope', `with (scope) { ${js}; return h; }`)({
    ptyToAgent: new Map([['p1', 'kevin-1']]),
    ptyEngine: new Map([['p1', { name: 'Kevin', bin: 'kimi' }]]),
    hive: { markDegraded: (n) => marked.push(n), appendLog: (e) => logs.push(e) },
    mainT: (key, vars) => `${key}|${vars.name}|${vars.login}`,
    loginCommandFor: L.loginCommandFor
  });
  h('p1');
  h('not-an-agent');
  assert.deepEqual(marked, [{ agentId: 'kevin-1', name: 'Kevin', reason: 'login-required', message: 'mainUi.degradedLoginRequired|Kevin|`kimi login`' }]);
  assert.equal(logs[0].kind, 'agent-login-required');
});
