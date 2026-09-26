'use strict';

/**
 * Hooks run under `/bin/sh` with a bare PATH (`/usr/bin:/bin:…`). A hook command
 * of `node "<shim>"` therefore exits 127 — "node: command not found" — on every
 * machine where node lives in a shell-managed prefix (nvm, volta, Homebrew).
 *
 * The fix is `<hive>/bin/hive-node`: a one-line wrapper around Electron's OWN
 * bundled node (`ELECTRON_RUN_AS_NODE=1 exec "<execPath>"`). Every hook installer
 * must route through it.
 *
 * A wrapper SCRIPT rather than an inline `ELECTRON_RUN_AS_NODE=1 "<exe>" …`
 * prefix, because that prefix is POSIX-sh syntax and a hard error under cmd.exe —
 * which is what runs hook commands on Windows.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

const POSIX = process.platform !== 'win32';
const STRIPPED_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'md-hive-node-'));
}

function isolatedHomes(t) {
  const base = tmpHome();
  const home = path.join(base, 'user');
  const harness = path.join(base, 'harness');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const realHome = process.env.HOME;
  const realProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    if (realProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realProfile;
  });
  assert.equal(os.homedir(), home, 'home redirect failed — aborting before touching the real home');
  return { home, harness };
}

const launcherIn = (home) =>
  path.join(home, 'hive', 'bin', POSIX ? 'hive-node' : 'hive-node.cmd');

/** Every file under `dir`. */
function walk(dir, out = []) {
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Sweep every config an installer wrote for commands that invoke one of our
 *  shims. Path-agnostic on purpose, so a new installer cannot be missed. */
function hookCommandsUnder(home) {
  const shim = /(cth-hook\.cjs|agy-hook\.cjs|grok-hook\.cjs|gemini-hook\.cjs)/;
  const found = [];
  for (const file of walk(home)) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!shim.test(text)) continue;
    // JSON hook configs: "command": "<…>"      TOML (codex): command = '<…>'
    for (const m of text.matchAll(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) found.push(JSON.parse(`"${m[1]}"`));
    for (const m of text.matchAll(/command = '([^']+)'/g)) found.push(m[1]);
  }
  return found.filter((c) => shim.test(c));
}

const usesLauncher = (cmd, launcher) => cmd.startsWith(launcher) || cmd.startsWith(`"${launcher}"`);

async function run(cmd, env) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', cmd], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    // These commands are EXPECTED to exit before the payload lands — the control
    // case below asserts `node "<shim>"` exits 127 under a stripped PATH. A child
    // that is already gone makes this write EPIPE, and an unhandled 'error' on
    // stdin rejects the test rather than the command under test failing. The exit
    // code is what this helper reports, so a lost write is not a lost signal.
    // Narrow on purpose: EPIPE is the expected one and is swallowed, anything
    // else (EACCES, ERR_STREAM_DESTROYED) is surfaced through the stderr this
    // helper already returns, so an unexpected stdin fault names itself instead
    // of vanishing.
    child.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE') stderr += `stdin: ${e.message}\n`;
    });
    child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: 's1' }));
    // SETTLES ON EVERY PATH (t-441): a spawn 'error' (shell missing, EACCES)
    // may never emit 'close', and this helper used to resolve only there — the
    // same only-happy-path shape as the :335 autopsy below, with the same
    // symptom: a pending promise, a cancelled test, `# fail 0`. A settle guard
    // keeps close-after-error from double-resolving.
    let settled = false;
    const settle = (r) => { if (!settled) { settled = true; resolve(r); } };
    child.on('error', (e) => settle({ code: null, stderr: `${stderr}spawn: ${e.message}\n` }));
    child.on('close', (code) => settle({ code, stderr }));
  });
}

test('ensureHive writes an executable bundled-node launcher', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const launcher = launcherIn(home);
  assert.equal(fs.existsSync(launcher), true);
  const body = fs.readFileSync(launcher, 'utf8');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/, 'without this the binary opens a second app window');
  assert.ok(body.includes(process.execPath), 'execPath is re-baked each bootstrap so an app move/update heals');
  if (POSIX) assert.ok(fs.statSync(launcher).mode & 0o111, 'must be executable');
});

test('the launcher prefers a real system node, with an existence fallback if it later disappears (t-867/H5)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-fake-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const launcher = launcherIn(home);
  const body = fs.readFileSync(launcher, 'utf8');
  if (!POSIX) { t.skip('POSIX-only: the .cmd form is covered by hive-runtime-path.test.cjs'); return; }
  assert.ok(body.includes(fakeNode), 'the detected system node path must be baked into the launcher');
  assert.match(body, /^if \[ -x /m, 'must re-check the path still exists at hook-fire time, not just at bootstrap');

  // The fake node disappears after bootstrap (uninstalled mid-session) — the
  // launcher must still fall through to Electron-as-node, not exit 127.
  fs.rmSync(fakeNode);
  const out = spawnSync(launcher, ['-e', 'process.exit(0)'], { encoding: 'utf8' });
  assert.equal(out.status, 0, `launcher must survive its cached system node vanishing: ${out.stderr}`);
});

test('t-867/R1 (Angela\'s gate): rejects a candidate path containing a double-quote — it would break the wrapper\'s own quoting', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: the .cmd wrapper has its own quoting, covered by hive-runtime-path.test.cjs'); return; }

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'md-quote-node-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const fakeNodeDir = path.join(parent, 'we"ird');
  fs.mkdirSync(fakeNodeDir);
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });
  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(fakeNode), 'a `"` in the path must never be baked in — a quoted `"${path}"` around it would be syntactically broken');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
});

test('t-867/R2 (Angela\'s gate): rejects a relative match — `command -v` off a relative PATH entry resolves against a cwd the wrapper cannot share', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: `where` on Windows always answers with an absolute path'); return; }

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-rel-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const relDir = path.relative(process.cwd(), fakeNodeDir);
  const realPath = process.env.PATH;
  process.env.PATH = `${relDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  // What `command -v` will ACTUALLY answer with — a relative string, not `fakeNode` (the
  // absolute path built above). Asserting against `fakeNode` here would be vacuous: it would
  // never appear in the launcher body whether or not the fix is present, since the candidate
  // that's ever considered is this relative one.
  const relNode = path.join(relDir, 'node');
  const probe = spawnSync('/bin/sh', ['-c', 'command -v node']).stdout.toString().trim();
  assert.equal(probe, relNode, 'precondition: `command -v` must answer with the relative form this test means to reject');

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });
  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(relNode), 'a relative `command -v` match must never be baked in — the main process\'s cwd and a hook\'s cwd can differ');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
});

test('t-867 (Kelly\'s gate, minor): rejects a candidate path containing `$` or a backtick — POSIX sh would expand/execute it inside the wrapper\'s own "${path}"', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: the .cmd wrapper has its own quoting rules'); return; }

  for (const badSegment of ['we$rd', 'we`rd']) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'md-expand-node-'));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const fakeNodeDir = path.join(parent, badSegment);
    fs.mkdirSync(fakeNodeDir);
    const fakeNode = path.join(fakeNodeDir, 'node');
    fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\nexit 0\n', 'utf8');
    fs.chmodSync(fakeNode, 0o755);

    const realPath = process.env.PATH;
    process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
    try {
      const hive = new HiveManager(() => home);
      await hive.ensureAgent({ id: `a-${badSegment}`, name: 'A', provider: 'claude', cwd: home });
      const body = fs.readFileSync(launcherIn(home), 'utf8');
      assert.ok(!body.includes(fakeNode), `a path containing ${JSON.stringify(badSegment)} must never be baked in — it would expand/execute inside the wrapper's own double quotes`);
      assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
    } finally {
      process.env.PATH = realPath;
    }
  }
});

test('the launcher never uses a system node older than the minimum supported major (opt-in only per the human)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: the .cmd form is covered by hive-runtime-path.test.cjs'); return; }

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-old-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v8.0.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(fakeNode), 'a too-old system node must never be baked in — the default stays Electron-as-node');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/, 'the unconditional Electron fallback must still be there, unforced');
});

test('t-867/N10 (Kelly\'s gate): a v14 node clears the OLD floor but must be rejected under the raised one — hive-node also runs md-slack-reply.cjs/kg-core.cjs, which need >=16', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: the .cmd form is covered by hive-runtime-path.test.cjs'); return; }

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-v14-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v14.20.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(fakeNode), 'v14 clears the pre-gate minimum (12) but not the raised one (16) — must stay rejected');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
});

test('t-867/N8 (Kelly\'s gate): a node whose --version prints garbage is rejected, not trusted', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: the .cmd form is covered by hive-runtime-path.test.cjs'); return; }

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-garbage-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  // Prints something that never matches `/^v?(\d+)\./` — a broken/misbehaving binary,
  // not merely an old one. `Number(undefined)` is NaN, and `NaN < MIN_SYSTEM_NODE_MAJOR`
  // is ALWAYS false, so a mutant that drops the `!Number.isFinite(major) ||` guard would
  // let this candidate through unless a test actually exercises this exact shape.
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "not a version"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(fakeNode), 'an unparseable --version must be treated as "no usable system node", not silently trusted');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/);
});

test('t-867/N6 (Kelly\'s gate): detection that throws mid-check (e.g. a candidate vanishing between existsSync and realpathSync) never breaks the launcher', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: exercises the sh-wrapper detection path directly'); return; }

  const fakeNodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-throw-node-'));
  t.after(() => fs.rmSync(fakeNodeDir, { recursive: true, force: true }));
  const fakeNode = path.join(fakeNodeDir, 'node');
  fs.writeFileSync(fakeNode, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v20.0.0"; exit 0; fi\nexit 0\n', 'utf8');
  fs.chmodSync(fakeNode, 0o755);

  const realPath = process.env.PATH;
  process.env.PATH = `${fakeNodeDir}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  // Targets ONLY the candidate this test cares about — every other realpathSync call
  // the bootstrap makes (home resolution, Codex exposure, its own shim comparison on
  // an unrelated path) must keep working normally, or this would test nothing but its
  // own collateral damage.
  const realRealpathSync = fs.realpathSync;
  fs.realpathSync = (p, ...rest) => {
    if (p === fakeNode) throw new Error('t-867/N6: simulated ELOOP/EACCES mid-detection');
    return realRealpathSync(p, ...rest);
  };
  t.after(() => { fs.realpathSync = realRealpathSync; });

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(fakeNode), 'a throwing detection must be treated exactly like "no system node found", never a hard failure');
  assert.match(body, /ELECTRON_RUN_AS_NODE=1/, 'the unconditional Electron fallback must still be there');
});

test('the launcher does not mistake its own runtime shim for a real system node', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (!POSIX) { t.skip('POSIX-only: uses the shell PATH lookup directly'); return; }

  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });
  const runtimeNode = path.join(home, 'hive', 'bin', 'runtime', 'node');
  assert.equal(fs.existsSync(runtimeNode), true, 'precondition: the runtime shim must exist');

  const realPath = process.env.PATH;
  process.env.PATH = `${path.dirname(runtimeNode)}${path.delimiter}${realPath}`;
  t.after(() => { process.env.PATH = realPath; });

  // Re-bootstrap with ONLY our own shim newly ahead on PATH — must not "detect"
  // itself as a real system node and bake in a self-reference.
  await hive.ensureAgent({ id: 'a2', name: 'B', provider: 'claude', cwd: home });
  const body = fs.readFileSync(launcherIn(home), 'utf8');
  assert.ok(!body.includes(runtimeNode), 'must never bake its own runtime shim in as "the system node"');
});

test('the claude hook + statusLine commands run through the launcher', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const launcher = launcherIn(home);
  const settings = JSON.parse(fs.readFileSync(path.join(home, 'hive/agents/a1/settings.json'), 'utf8'));
  const commands = [
    ...Object.values(settings.hooks).flatMap((matchers) => matchers.flatMap((m) => m.hooks.map((h) => h.command))),
    settings.statusLine.command
  ];

  assert.ok(commands.length > 0);
  for (const cmd of commands) assert.equal(usesLauncher(cmd, launcher), true, cmd);
});

test('every hook installer routes through the launcher — none left on bare node', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  // agy and grok install into the USER's home. Redirect it, and refuse to run
  // rather than write into the developer's real ~/.gemini / ~/.grok.
  const realHome = process.env.HOME;
  const realProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    if (realProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realProfile;
  });
  assert.equal(os.homedir(), home, 'home redirect failed — aborting before touching the real home');

  hive.installAgyHooks();
  hive.installGrokHooks();
  hive.installGeminiHooks(path.join(home, 'hive/agents/a1'));
  hive.installCodexHooks(path.join(home, 'hive/agents/a1'), 'a1');

  const launcher = launcherIn(home);
  const commands = hookCommandsUnder(home);
  // claude (Stop/statusLine/…) + agy + grok + codex.
  assert.ok(commands.length >= 4, `expected commands from all installers, got ${commands.length}`);
  const bare = commands.filter((c) => !usesLauncher(c, launcher));
  assert.deepEqual(bare, [], 'these hook commands would exit 127 wherever node is not on the bare PATH');

  for (const shim of ['agy-hook.cjs', 'grok-hook.cjs', 'gemini-hook.cjs']) {
    assert.ok(commands.some((c) => c.includes(shim)), `${shim} installer produced no command`);
  }
});

test('Codex rollouts remain isolated and are visible under the standard scan roots', (t) => {
  const { home, harness } = isolatedHomes(t);
  const hive = new HiveManager(() => harness);
  hive.ensureHive();
  const agentDir = path.join(harness, 'hive', 'agents', 'a1');
  const codexHome = path.join(agentDir, '.codex');
  const files = {
    sessions: path.join('2026', '08', '21', 'rollout-live.jsonl'),
    archived_sessions: 'rollout-archived.jsonl'
  };
  for (const [kind, relative] of Object.entries(files)) {
    const file = path.join(codexHome, kind, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${kind}\n`, 'utf8');
  }

  hive.installCodexHooks(agentDir, 'a1');

  const targets = {};
  for (const [kind, relative] of Object.entries(files)) {
    const isolated = path.join(codexHome, kind);
    assert.equal(fs.lstatSync(isolated).isSymbolicLink(), true,
      `${kind} must stay reachable from the isolated CODEX_HOME`);
    targets[kind] = fs.realpathSync(isolated);
    assert.equal(targets[kind].startsWith(
      path.join(fs.realpathSync(home), '.codex', kind, 'munder-difflin') + path.sep
    ), true, `${targets[kind]} is outside the standard Codex scan root under ${home}`);
    assert.equal(fs.readFileSync(path.join(isolated, relative), 'utf8'), `${kind}\n`,
      `existing ${kind} data was lost during exposure`);
  }

  hive.installCodexHooks(agentDir, 'a1');
  for (const kind of Object.keys(files)) {
    assert.equal(fs.realpathSync(path.join(codexHome, kind)), targets[kind],
      `reinstalling hooks moved ${kind} again`);
  }
});

test('bootstrap exposes archived Codex agents without respawning them', (t) => {
  const { home, harness } = isolatedHomes(t);
  const root = path.join(harness, 'hive');
  const agentDir = path.join(root, 'agents', 'a1');
  const sessions = path.join(agentDir, '.codex', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, 'rollout-old.jsonl'), 'old\n', 'utf8');
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify({
    godId: null,
    agents: { a1: { id: 'a1', name: 'A', provider: 'codex', cwd: harness, archived: true } }
  }), 'utf8');

  new HiveManager(() => harness).ensureHive();

  assert.equal(fs.lstatSync(sessions).isSymbolicLink(), true,
    'an archived agent is never respawned, so bootstrap must expose its rollouts');
  assert.equal(fs.realpathSync(sessions).startsWith(
    path.join(fs.realpathSync(home), '.codex', 'sessions', 'munder-difflin') + path.sep
  ), true);
  assert.equal(fs.readFileSync(path.join(sessions, 'rollout-old.jsonl'), 'utf8'), 'old\n');
});

test('a missing exposed directory is repaired on the next spawn', (t) => {
  const { home, harness } = isolatedHomes(t);
  const hive = new HiveManager(() => harness);
  hive.ensureHive();
  const agentDir = path.join(harness, 'hive', 'agents', 'a1');
  const sessions = path.join(agentDir, '.codex', 'sessions');
  const staleTarget = path.join(home, '.codex', 'sessions', 'munder-difflin', 'stale', 'a1');
  fs.mkdirSync(staleTarget, { recursive: true });
  fs.mkdirSync(path.dirname(sessions), { recursive: true });
  fs.symlinkSync(staleTarget, sessions, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmSync(staleTarget, { recursive: true, force: true });

  hive.installCodexHooks(agentDir, 'a1');

  assert.equal(fs.lstatSync(sessions).isSymbolicLink(), true);
  assert.equal(fs.statSync(sessions).isDirectory(), true, 'the stale link still has no writable target');
});

test('an unsafe agent id cannot escape the Munder scan namespace', (t) => {
  const { home, harness } = isolatedHomes(t);
  const hive = new HiveManager(() => harness);
  hive.ensureHive();
  const codexHome = path.join(harness, 'hive', 'agents', 'safe', '.codex');
  const sessions = path.join(codexHome, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, 'rollout.jsonl'), 'safe\n', 'utf8');

  assert.throws(() => hive.exposeCodexDataDir(
    codexHome, path.join(home, '.codex'), '../outside', 'sessions'
  ), /invalid agent id/);
  assert.equal(fs.readFileSync(path.join(sessions, 'rollout.jsonl'), 'utf8'), 'safe\n');
  assert.equal(fs.existsSync(path.join(home, '.codex', 'sessions', 'munder-difflin', 'outside')), false);
});

test('reset cleanup removes only exposed Munder rollouts', (t) => {
  const { home, harness } = isolatedHomes(t);
  const hive = new HiveManager(() => harness);
  hive.ensureHive();
  const agentDir = path.join(harness, 'hive', 'agents', 'a1');
  const isolated = path.join(agentDir, '.codex', 'sessions');
  fs.mkdirSync(isolated, { recursive: true });
  fs.writeFileSync(path.join(isolated, 'rollout-munder.jsonl'), 'munder\n', 'utf8');
  const personal = path.join(home, '.codex', 'sessions', '2026', '08', '21', 'rollout-personal.jsonl');
  fs.mkdirSync(path.dirname(personal), { recursive: true });
  fs.writeFileSync(personal, 'personal\n', 'utf8');
  hive.installCodexHooks(agentDir, 'a1');
  const exposed = fs.realpathSync(isolated);

  hive.removeExposedCodexData();

  assert.equal(fs.existsSync(exposed), false, 'reset left Munder rollout data behind');
  assert.equal(fs.readFileSync(personal, 'utf8'), 'personal\n', 'reset touched a personal Codex session');
});

test('Gemini gets isolated lifecycle settings and an interactive protocol seed', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const injection = await hive.ensureAgent({
    id: 'gemini-1',
    name: 'Gemini',
    provider: 'gemini',
    cwd: home
  });

  const settingsPath = injection.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  assert.equal(typeof settingsPath, 'string');
  assert.ok(settingsPath.startsWith(path.join(home, 'hive', 'agents', 'gemini-1')));
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(
    Object.keys(settings.hooks),
    ['SessionStart', 'BeforeAgent', 'BeforeTool', 'AfterTool', 'AfterAgent']
  );
  assert.equal(settings.hooksConfig.enabled, true);
  assert.equal(settings.hooks.BeforeTool[0].matcher, '.*');
  assert.ok(settings.hooks.AfterAgent[0].hooks[0].command.includes('gemini-hook.cjs'));
  assert.equal(injection.args[0], '-i');
  assert.match(injection.args[1], /HIVE PROTOCOL/);
});

test('a hook fires with NO node on PATH, and its payload reaches HIVE_SOCK', { skip: !POSIX }, async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'a1', name: 'A', provider: 'claude', cwd: home });

  const sock = path.join(home, 'hive', 'hooks.sock');
  try { fs.unlinkSync(sock); } catch { /* not there */ }

  const received = [];
  const server = net.createServer((conn) => {
    let buf = '';
    conn.on('error', () => { /* the shim may hang up first */ });
    conn.on('data', (d) => { buf += d; });
    // The shim writes its payload and waits for OUR end() — it never half-closes,
    // so the payload is only complete on 'close', not 'end'.
    conn.on('close', () => { if (buf) received.push(buf); });
    conn.write(JSON.stringify({ ok: true }) + '\n', () => conn.end());
  });
  server.on('error', () => { /* keep a socket error out of the test process */ });

  // THE BIND CAN BE REFUSED, AND THAT USED TO BE INVISIBLE.
  //
  // This was `await new Promise((resolve) => server.listen(sock, resolve))`. When
  // the environment forbids AF_UNIX the listen fails, `server` emits 'error' —
  // swallowed by the handler directly above — and the success callback NEVER
  // runs, so that promise stays pending for the life of the process. node:test
  // then reports the subtest as `failureType: 'cancelledByParent'`, and a
  // cancelled test does NOT count toward `# fail`: the file exits with
  // `# tests 10 / # pass 9 / # fail 0`, which reads as a clean run.
  //
  // MEASURED, not deduced: a bare `net.createServer().listen(<tmp>/x.sock)` in
  // that sandbox emits `EPERM: operation not permitted` and neither callback
  // fires. Outside it the bind succeeds and this test runs for real, which is the
  // floor's standard anyway — the point is that the two are now distinguishable
  // instead of both looking green.
  //
  // So the promise settles on BOTH outcomes, and a refused bind becomes a SKIP
  // with its reason. A skip is counted and printed; a cancellation is neither.
  // Anything else that goes wrong after a successful bind stays a real failure —
  // this must not become a blanket "if it did not work, never mind".
  const bind = await new Promise((resolve) => {
    server.once('error', (err) => resolve({ ok: false, err }));
    server.listen(sock, () => resolve({ ok: true }));
  });
  t.after(() => server.close());
  if (!bind.ok) {
    t.skip(`cannot bind a unix socket in this environment (${bind.err.code}) — `
      + 'the hook payload path is unobservable here. Run the suite with the sandbox off, '
      + 'which is what the floor does, and this exercises the real handshake.');
    return;
  }

  const env = { PATH: STRIPPED_PATH, HIVE_SOCK: sock, AGENT_ID: 'a1', HOME: home };
  const shim = path.join(home, 'hive/bin/cth-hook.cjs');

  // Control: the command shape used before the fix. Only meaningful if node is
  // genuinely absent from the stripped PATH (it is on a dev machine using nvm,
  // volta or Homebrew; it is not on an image with /usr/bin/node).
  const probe = await run('command -v node', env);
  if (probe.code !== 0) {
    const before = await run(`node "${shim}"`, env);
    assert.equal(before.code, 127, 'the bug: bare `node` is not resolvable from a hook');
  }

  // NOTE: async spawn, not spawnSync — the shim connects back to a socket THIS
  // process is serving, so a sync call would block our own event loop and
  // deadlock the handshake.
  const settings = JSON.parse(fs.readFileSync(path.join(home, 'hive/agents/a1/settings.json'), 'utf8'));
  const after = await run(settings.hooks.Stop[0].hooks[0].command, env);
  assert.equal(after.code, 0, `hook failed under a stripped PATH: ${after.stderr}`);

  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(received.length > 0,
    'nothing arrived at HIVE_SOCK. The bind succeeded, so this is the handshake failing rather '
    + 'than the environment refusing sockets — that case skips above and never reaches here.');
  assert.match(received[0], /"hook_event_name"\s*:\s*"Stop"/);
});
