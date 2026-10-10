'use strict';

/**
 * t-611: on Nicolás's Inspiron (MSPC 0.4.646), god's pane showed only
 * `execvp(3) failed.: Permiso denegado`. Both CLI resolvers (shellEnv.resolveCommand,
 * pty.ts resolveCommandUncached) accepted a `which` hit or an install-dir candidate
 * with existsSync ALONE, so a non-executable file (or a directory) named `claude` went
 * to node-pty and execvp failed with EACCES.
 *
 * Now a candidate counts only if it is an EXECUTABLE REGULAR FILE (symlinks followed);
 * anything else is skipped and the search goes on. When the only match is present
 * but not executable, the spawn shows a clear, translated line in the pane with the
 * path and the fix (`chmod +x <path>`), instead of the raw execvp error and instead
 * of the missing-CLI installer re-installing it.
 *
 * shellEnv.ts is tested for real against temp files; pty.ts (node-pty is native) and
 * index.ts are pinned against their source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const SE = loadTs('src/main/shellEnv.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const posix = process.platform !== 'win32';

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't611-'));
  const file = (rel, mode) => { const p = path.join(d, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '#!/bin/sh\nexit 0\n'); fs.chmodSync(p, mode); return p; };
  return { d, file, done: () => fs.rmSync(d, { recursive: true, force: true }) };
}

test('t611: executableState — an executable file is ok; a non-executable file is blocked; a directory or a missing path is skipped', { skip: !posix }, () => {
  const t = tmp();
  try {
    const exe = t.file('exe/claude', 0o755);
    const noexec = t.file('noexec/claude', 0o644);
    const dir = path.join(t.d, 'dir', 'claude'); fs.mkdirSync(dir, { recursive: true });
    const link = path.join(t.d, 'link-claude'); fs.symlinkSync(exe, link);
    assert.equal(SE.executableState(exe), 'ok');
    assert.equal(SE.executableState(link), 'ok', 'a symlink is followed to its target');
    assert.equal(SE.executableState(noexec), 'blocked');
    assert.equal(SE.executableState(dir), 'missing', 'a directory named claude is never a binary');
    assert.equal(SE.executableState(path.join(t.d, 'nope')), 'missing');
  } finally { t.done(); }
});

test('t611: firstExecutable skips a non-executable file and a directory and takes the next working binary; with none, it names the blocked one', { skip: !posix }, () => {
  const t = tmp();
  try {
    const noexec = t.file('a/claude', 0o644);
    const dir = path.join(t.d, 'b', 'claude'); fs.mkdirSync(dir, { recursive: true });
    const exe = t.file('c/claude', 0o755);
    assert.deepEqual(SE.firstExecutable([noexec, dir, exe]), { path: exe });
    assert.deepEqual(SE.firstExecutable([dir, noexec]), { blocked: noexec });
    assert.deepEqual(SE.firstExecutable([dir, path.join(t.d, 'nope')]), {});
    assert.deepEqual(SE.firstExecutable([]), {});
  } finally { t.done(); }
});

test('t611: shellEnv.resolveCommand passes over a non-executable install-dir candidate to a working one; with only that one it resolves nothing', { skip: !posix }, () => {
  const t = tmp();
  const home = process.env.HOME;
  const cmd = 'mspc-t611-probe'; // never on PATH, so `which` misses and the candidates decide
  try {
    process.env.HOME = t.d;
    t.file(`.local/bin/${cmd}`, 0o644); // earlier candidate: present, NOT executable
    assert.equal(SE.resolveCommand(cmd), cmd, 'only a non-executable match → unresolved (never handed to execvp)');
    const exe = t.file(`.claude/local/${cmd}`, 0o755); // later candidate: works
    assert.equal(SE.resolveCommand(cmd), exe);
  } finally { process.env.HOME = home; t.done(); }
});

test("t611 (the Inspiron's real case): /usr/local/bin/claude → a 500-byte NON-executable npm claude-code stub is blocked, and the npm package is named for the hint", { skip: !posix }, () => {
  const t = tmp();
  try {
    const pkg = path.join(t.d, 'usr/local/node/lib/node_modules/@anthropic-ai/claude-code');
    const stub = path.join(pkg, 'bin', 'claude.exe');
    fs.mkdirSync(path.dirname(stub), { recursive: true });
    fs.writeFileSync(stub, '#!/bin/sh\necho "Error: claude native binary not installed"\n'.padEnd(500, '#'));
    fs.chmodSync(stub, 0o664); // -rw-rw-r--: the postinstall never ran
    const link = path.join(t.d, 'usr/local/bin/claude');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(stub, link);
    assert.equal(fs.statSync(stub).size, 500);
    assert.equal(SE.executableState(link), 'blocked', 'followed through the symlink: present, not executable');
    assert.deepEqual(SE.firstExecutable([link]), { blocked: link });
    assert.equal(SE.claudeNpmPackageOf(link), fs.realpathSync(pkg));
    assert.equal(SE.claudeNpmPackageOf(t.file('plain/claude', 0o644)), null, 'a non-npm blocked file gets no npm hint');
    assert.equal(SE.claudeNpmPackageOf(path.join(t.d, 'nope')), null);
  } finally { t.done(); }
});

test('t611: the blocked-binary notice script prints its message literally and exits 1 (the message is an argument, never shell text)', { skip: !posix }, () => {
  const hostile = 'x "$(echo pwned)" `id` $HOME; exit 0';
  const r = spawnSync('/bin/sh', ['-c', SE.BLOCKED_NOTICE_SCRIPT, 'mspc', hostile], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, `${hostile}\n`);
});

test('t611: pty.ts — both POSIX branches check executability, a blocked match is reported (not cached), and spawn prints the fix instead of execvp', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /if \(command\.includes\('\/'\) \|\| command\.includes\('\\\\'\)\) \{\n\s+const state = executableState\(command\);/);
  assert.match(pty, /const pick = firstExecutable\(\[\.\.\.\(whichPath \? \[whichPath\] : \[\]\), \.\.\.candidates\]\);\n\s+if \(pick\.path\) return \{ path: pick\.path, found: true \};\n\s+if \(pick\.blocked\) return \{ path: command, found: false, blocked: pick\.blocked \};/);
  assert.match(pty, /commandBlockedAt\(command: string\): string \| null \{\n\s+return this\.resolveCommand\(command\)\.blocked \?\? null;/);
  assert.match(pty, /if \(resolution\.blocked && typeof opts\.shellScript !== 'string'\) \{\n[\s\S]{0,400}?file = '\/bin\/sh';\n[\s\S]{0,200}?const pkg = claudeNpmPackageOf\(resolution\.blocked\);\n\s+const notice = mainT\('mainUi\.cliNotExecutable', \{ path: resolution\.blocked \}\)\n\s+\+ \(pkg \? `\\n\$\{mainT\('mainUi\.cliNpmIncomplete', \{ pkg \}\)\}` : ''\);\n\s+spawnArgs = \['-c', BLOCKED_NOTICE_SCRIPT, 'mspc', notice\];/);
  // the command-name guard still precedes `which` (command-name-validation pins it too)
  assert.ok(pty.indexOf('if (!isSafeCommandName(command)) return { path: command, found: false };') < pty.indexOf('captureFromLoginShell(`which ${command}`)'));
});

test('t611: index.ts — a present-but-not-executable engine never sends the person to the missing-CLI installer', () => {
  // t-2029: also excludes a broken npm shim (brokenShim) — reinstalling over it would
  // just reproduce the EBUSY that half-wrote it in the first place.
  assert.match(src('src/main/index.ts'), /if \(!opts\.noAutoInstall && !ptyManager\.isCommandAvailable\(bin\) && !ptyManager\.commandBlockedAt\(bin\) && !brokenShim\) \{/);
});

test('t611: the pane line is translated in all four locales and carries the path and the chmod fix', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const v = JSON.parse(src(`src/renderer/src/i18n/locales/${l}.json`)).mainUi.cliNotExecutable;
    assert.ok(typeof v === 'string', l);
    assert.equal((v.match(/\{\{path\}\}/g) || []).length, 2, `${l}: the path, twice`);
    assert.match(v, /chmod \+x \{\{path\}\}/, `${l}: the fix`);
    const h = JSON.parse(src(`src/renderer/src/i18n/locales/${l}.json`)).mainUi.cliNpmIncomplete;
    assert.equal((h.match(/\{\{pkg\}\}/g) || []).length, 2, `${l}: the npm package, twice`);
    assert.match(h, /node \{\{pkg\}\}\/install\.cjs/, `${l}: the npm fix`);
  }
});
