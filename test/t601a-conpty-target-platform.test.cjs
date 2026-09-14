'use strict';

/**
 * t-601a — the node-pty conpty crash guard must follow the PACKAGE TARGET, not
 * the build host. tools/patch-node-pty-conpty.cjs's original CLI form gated on
 * `process.platform`, the host running it — right for a native postinstall,
 * wrong for packaging: a win32 build cross-packaged from Linux/macOS has a
 * non-win32 `process.platform` while the node-pty file it must patch is the
 * win32-targeted one about to ship (kevin, t-601's Linux -> Windows portable
 * proof build shipped this unpatched before the fix). Fixed by extracting the
 * patch into a pure `applyConptyPatch(path)` function and adding an
 * electron-builder `afterPack` hook (build/afterPack-conpty.cjs) gated on
 * `context.electronPlatformName` — the PACKAGE target — instead.
 *
 * Pins here: (1) applyConptyPatch itself, patch + idempotent + missing-file;
 * (2) the afterPack hook patches a win32-target's packaged output regardless
 * of the host, and leaves a non-win32 target's output alone; (3) the wiring —
 * electron-builder.yml actually declares the hook, and the CLI/postinstall
 * entry point still gates on the host platform (unchanged, on purpose: that
 * path is for a native install, not packaging).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { applyConptyPatch } = require('../tools/patch-node-pty-conpty.cjs');
const afterPackConpty = require('../build/afterPack-conpty.cjs').default;

const UNPATCHED = [
  'function foo(shellPid) {',
  '  var consoleProcessList = getConsoleProcessList(shellPid);',
  '  process.send({ consoleProcessList: consoleProcessList });',
  '}'
].join('\n');

function tmpFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conpty-test-'));
  const p = path.join(dir, 'conpty_console_list_agent.js');
  if (content !== null) fs.writeFileSync(p, content, 'utf8');
  return p;
}

// ── (1) applyConptyPatch: the pure function ─────────────────────────────────

test('applyConptyPatch: guards the unguarded call and the process.send, returns true', () => {
  const p = tmpFile(UNPATCHED);
  const changed = applyConptyPatch(p);
  assert.equal(changed, true);
  const out = fs.readFileSync(p, 'utf8');
  assert.match(out, /try \{ consoleProcessList = getConsoleProcessList\(shellPid\); \} catch \(e\) \{ consoleProcessList = \[\]; \}/);
  assert.match(out, /try \{ process\.send\(\{ consoleProcessList: consoleProcessList \}\); \} catch \(e\) \{ \/\* parent gone \*\/ \}/);
  assert.match(out, /PATCHED: AttachConsole can fail/);
});

test('applyConptyPatch: idempotent — a second call on the already-patched file is a no-op, returns false', () => {
  const p = tmpFile(UNPATCHED);
  assert.equal(applyConptyPatch(p), true);
  const onceOut = fs.readFileSync(p, 'utf8');
  assert.equal(applyConptyPatch(p), false, 'already patched, must not patch twice');
  assert.equal(fs.readFileSync(p, 'utf8'), onceOut, 'content must not change on the second call');
});

test('applyConptyPatch: a missing file is a safe no-op, returns false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conpty-test-'));
  assert.equal(applyConptyPatch(path.join(dir, 'nope.js')), false);
});

// ── (2) the afterPack hook: gated on the PACKAGE TARGET, not the host ──────

test('afterPack-conpty: a win32-target packaged output gets patched, regardless of the build host', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  const nested = path.join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'lib');
  fs.mkdirSync(nested, { recursive: true });
  const agent = path.join(nested, 'conpty_console_list_agent.js');
  fs.writeFileSync(agent, UNPATCHED, 'utf8');

  // The host running this test may be Linux/macOS/anything — the hook must not
  // care: only context.electronPlatformName decides.
  return Promise.resolve(afterPackConpty({ electronPlatformName: 'win32', appOutDir: dir })).then(() => {
    assert.match(fs.readFileSync(agent, 'utf8'), /PATCHED: AttachConsole can fail/,
      'a win32 package target must be patched even though process.platform is ' + process.platform);
  });
});

test('afterPack-conpty: a linux-target packaged output is left completely untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  const nested = path.join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'lib');
  fs.mkdirSync(nested, { recursive: true });
  const agent = path.join(nested, 'conpty_console_list_agent.js');
  fs.writeFileSync(agent, UNPATCHED, 'utf8');

  await afterPackConpty({ electronPlatformName: 'linux', appOutDir: dir });
  assert.equal(fs.readFileSync(agent, 'utf8'), UNPATCHED, 'a non-win32 target must never be touched');
});

test('afterPack-conpty: a darwin target with no node-pty at all (e.g. asar not unpacked there) never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  await assert.doesNotReject(afterPackConpty({ electronPlatformName: 'darwin', appOutDir: dir }));
});

test('afterPack-conpty: a win32 target whose file is already patched is a safe idempotent no-op', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  const nested = path.join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'lib');
  fs.mkdirSync(nested, { recursive: true });
  const agent = path.join(nested, 'conpty_console_list_agent.js');
  applyConptyPatch(agent) || fs.writeFileSync(agent, UNPATCHED, 'utf8'); // seed unpatched
  applyConptyPatch(agent); // patch once directly
  const already = fs.readFileSync(agent, 'utf8');
  await afterPackConpty({ electronPlatformName: 'win32', appOutDir: dir }); // e.g. a genuine Windows host build
  assert.equal(fs.readFileSync(agent, 'utf8'), already, 'must not double-patch a file the postinstall step already guarded');
});

test("afterPack-conpty (Kelly's nit): a win32 target whose agent file is MISSING throws, refusing to ship silently unpatched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  // No node-pty tree created at all under dir — the agent file cannot exist.
  await assert.rejects(
    afterPackConpty({ electronPlatformName: 'win32', appOutDir: dir }),
    /missing or unreadable/
  );
});

test("afterPack-conpty (Kelly's nit): a win32 target whose agent file matches NEITHER form (an upstream node-pty change) throws", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterpack-test-'));
  const nested = path.join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'lib');
  fs.mkdirSync(nested, { recursive: true });
  const agent = path.join(nested, 'conpty_console_list_agent.js');
  fs.writeFileSync(agent, '// a hypothetical future node-pty rewrote this file entirely\n', 'utf8');
  await assert.rejects(
    afterPackConpty({ electronPlatformName: 'win32', appOutDir: dir }),
    /does not contain the expected patch marker/
  );
  // Refusing to ship it must not itself corrupt the file.
  assert.match(fs.readFileSync(agent, 'utf8'), /a hypothetical future node-pty/);
});

// ── (3) wiring ──────────────────────────────────────────────────────────────

test('electron-builder.yml declares the afterPack hook at the top level', () => {
  assert.match(read('electron-builder.yml'), /^afterPack: build\/afterPack-conpty\.cjs$/m);
});

test('the CLI/postinstall entry point still gates on the BUILD HOST platform, unchanged — that path is a native install, not packaging', () => {
  const src = read('tools/patch-node-pty-conpty.cjs');
  assert.match(src, /if \(require\.main === module\) \{\s*\n\s*if \(process\.platform !== 'win32'\) process\.exit\(0\);/);
});
