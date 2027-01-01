'use strict';
/**
 * t-525 (Jim's t-522 audit): the renderer → filesystem policy.
 *  F2  fs:listDir/readFile/readBinary/writeFile no longer trust a renderer-supplied ROOT:
 *      main allows only the agents' cwds (+ the hive root), never harnessHome as a whole.
 *  F4  safeJoin checks containment AFTER resolving symlinks (dangling ones included).
 *  F5  kg:ingestFiles applies the same root policy per path.
 * Everything runs on a throwaway tree under the OS temp dir: no real file is read.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// A tiny loader: transpile a main-process .ts and resolve its relative imports the same way.
const cache = new Map();
function load(rel) {
  const file = path.join(ROOT, rel.endsWith('.ts') ? rel : rel + '.ts');
  if (cache.has(file)) return cache.get(file).exports;
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  }).outputText;
  const mod = { exports: {} };
  cache.set(file, mod);
  new Function('module', 'exports', 'require', out)(mod, mod.exports, (r) =>
    r.startsWith('.') ? load(path.relative(ROOT, path.join(path.dirname(file), r))) : require(r));
  return mod.exports;
}
const fsm = load('src/main/fs');
const roots = load('src/main/fsRoots');

// ── the fixture: a harness home with a hive and a .claude, an agent cwd, and an outside dir
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't525-')));
const home = path.join(base, 'home');            // harnessHome
const hiveRoot = path.join(home, 'hive');
const cwd = path.join(base, 'work', 'repo');       // an agent's cwd
const outside = path.join(base, 'outside');
for (const d of [path.join(home, '.claude'), hiveRoot, path.join(cwd, 'src'), outside]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(home, '.claude', 'creds.json'), '{"fake":"not-a-real-secret"}');
fs.writeFileSync(path.join(cwd, 'src', 'a.ts'), 'export const a = 1;\n');
fs.writeFileSync(path.join(cwd, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
fs.symlinkSync(outside, path.join(cwd, 'escape'));                        // dir link out
fs.symlinkSync(path.join(outside, 'notyet.txt'), path.join(cwd, 'dang')); // dangling link out
fs.symlinkSync(cwd, path.join(base, 'cwd-link'));                        // a root reached via a link
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const SOURCES = {
  hiveRoot: () => hiveRoot,
  registryCwds: () => [cwd],
  ptyCwds: () => [],
  rosterCwds: () => roots.cwdsFromRoster({ agents: [{ cwd }], restorable: [{ cwd: 42 }], archived: 'x' })
};
const ALLOWED = roots.allowedRoots(SOURCES);

// ── F2: which roots
test('F2: the agents\' cwds and the hive root are roots; a subfolder of one counts', () => {
  assert.ok(roots.rootAllowed(cwd, ALLOWED));
  assert.ok(roots.rootAllowed(path.join(cwd, 'src'), ALLOWED));
  assert.ok(roots.rootAllowed(hiveRoot, ALLOWED));
  assert.ok(roots.rootAllowed(path.join(base, 'cwd-link'), ALLOWED), 'a link to a cwd resolves to that cwd');
});
test('F2 NEGATIVE: a renderer-supplied root outside every cwd is refused — "/", the outside dir, harnessHome itself', () => {
  for (const r of ['/', outside, home, path.join(home, '.claude'), base, 'relative/dir', '', 42, null, 'x\0y']) {
    assert.equal(roots.rootAllowed(r, ALLOWED), false, `must refuse ${JSON.stringify(r)}`);
  }
});
test('F2 NEGATIVE: a RELATIVE root is refused even when it would resolve inside a cwd from main\'s own cwd', () => {
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    assert.equal(roots.rootAllowed('src', ALLOWED), false, 'relative to whatever cwd main happens to have');
    assert.equal(roots.rootAllowed('.', ALLOWED), false);
  } finally { process.chdir(prev); }
});
test('F2: a "~" cwd counts once expanded, and one broken source never opens another', () => {
  const r = roots.allowedRoots({ hiveRoot: () => null, registryCwds: () => { throw new Error('down'); }, ptyCwds: () => ['~'], rosterCwds: () => [] });
  assert.deepEqual(r, [fs.realpathSync(os.homedir())]);
});
test('F2: roster cwds are read only as strings from agents/restorable/archived', () => {
  assert.deepEqual(roots.cwdsFromRoster({ agents: [{ cwd: '/a' }, null], restorable: [{ cwd: '/b' }], archived: [{ cwd: 5 }], queues: {} }), ['/a', '/b']);
  assert.deepEqual(roots.cwdsFromRoster(null), []);
});

// ── F4: safeJoin after symlinks
test('F4: inside paths still resolve; lexical escapes are still refused', () => {
  assert.equal(fsm.safeJoin(cwd, 'src/a.ts'), path.join(cwd, 'src/a.ts'));
  assert.equal(fsm.safeJoin(cwd, 'src/new-file.ts'), path.join(cwd, 'src/new-file.ts'), 'a file about to be written');
  assert.equal(fsm.safeJoin(cwd, '../outside/secret.txt'), null);
  assert.equal(fsm.safeJoin(cwd, path.join(outside, 'secret.txt')), null);
});
test('F4 NEGATIVE: a symlink inside the root that points out is refused — read, list and write', async () => {
  // The attack is real: lexically the path is inside the root.
  assert.ok(!path.relative(cwd, path.join(cwd, 'escape/secret.txt')).startsWith('..'));
  assert.equal(fsm.safeJoin(cwd, 'escape/secret.txt'), null);
  assert.equal((await fsm.readFileText(cwd, 'escape/secret.txt')).ok, false);
  assert.equal((await fsm.listDir(cwd, 'escape')).ok, false);
  assert.equal((await fsm.writeFileText(cwd, 'escape/planted.txt', 'x')).ok, false);
  assert.equal(fs.existsSync(path.join(outside, 'planted.txt')), false);
});
test('F4 NEGATIVE: a DANGLING symlink cannot be used to create a file outside the root', async () => {
  assert.equal((await fsm.writeFileText(cwd, 'dang', 'x')).ok, false);
  assert.equal(fs.existsSync(path.join(outside, 'notyet.txt')), false);
});
test('F4: a symlink that stays inside the root still works', async () => {
  fs.symlinkSync(path.join(cwd, 'src'), path.join(cwd, 'src-link'));
  const r = await fsm.readFileText(cwd, 'src-link/a.ts');
  assert.equal(r.ok, true);
});

// ── the legitimate callers: every renderer call site passes an agent cwd
test('callers: the four fs ops work with an agent cwd as root (FileTree, CodeEditor, IdePanel, useWorkspaceImage)', async () => {
  assert.ok(roots.rootAllowed(cwd, ALLOWED));
  assert.equal((await fsm.listDir(cwd, '')).ok, true);                      // FileTree
  assert.equal((await fsm.readFileText(cwd, 'src/a.ts')).ok, true);         // CodeEditor / IdePanel
  assert.equal((await fsm.readFileBinary(cwd, 'pic.png')).ok, true);         // useWorkspaceImage
  assert.equal((await fsm.writeFileText(cwd, 'src/a.ts', 'export const a = 2;\n')).ok, true); // CodeEditor / IdePanel save
});
const CALL_SITES = [
  ['src/renderer/src/components/FileTree.tsx', 'window.cth.listDir(root, rel)'],
  ['src/renderer/src/components/CodeEditor.tsx', 'window.cth.readFile(root, filePath)'],
  ['src/renderer/src/components/CodeEditor.tsx', 'window.cth.writeFile(root, filePath, content)'],
  ['src/renderer/src/ide/IdePanel.tsx', 'window.cth.readFile(root, rel)'],
  ['src/renderer/src/ide/IdePanel.tsx', 'window.cth.writeFile(root, rel, buf.content)'],
  ['src/renderer/src/hooks/useWorkspaceImage.ts', 'window.cth.readBinary(root, rel)']
];
test('callers: the renderer\'s fs call sites are exactly these (a new one must be checked against the root policy)', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []);
  const found = [];
  for (const f of walk(path.join(ROOT, 'src/renderer/src'))) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/window\.cth\.(listDir|readFile|readBinary|writeFile|kgIngestFiles)\(/g)) {
      found.push(path.relative(ROOT, f).split(path.sep).join('/') + ':' + m[1]);
    }
  }
  assert.deepEqual(found.sort(), CALL_SITES.map(([f, c]) => f + ':' + c.match(/cth\.(\w+)/)[1]).sort());
  for (const [f, c] of CALL_SITES) assert.ok(read(f).includes(c), `${f}: ${c}`);
});

// ── the wiring in main
const IX = read('src/main/index.ts');
test('wiring: each fs handler gates the root BEFORE its op, and the gate logs a refusal', () => {
  for (const [ch, op] of [['fs:listDir', 'listDir('], ['fs:readFile', 'readFileText('], ['fs:readBinary', 'readFileBinary('], ['fs:writeFile', 'writeFileText(']]) {
    const at = IX.indexOf(`ipcMain.handle('${ch}'`);
    const body = IX.slice(at, IX.indexOf('\n});', at));
    const gate = body.indexOf(`fsRootRefused('${ch}', root)`);
    assert.ok(gate !== -1 && gate < body.indexOf('return ' + op), `${ch} must gate before ${op}`);
  }
  assert.match(IX, /kind: 'fs-root-refused'/);
  const gate = IX.slice(IX.indexOf('function fsRootRefused'), IX.indexOf('\n}\n', IX.indexOf('function fsRootRefused')));
  assert.match(gate, /if \(rootAllowed\(root, allowedRoots\(fsRootSources\)\)\) return null;/, 'the gate passes ONLY an allowed root');
  assert.match(gate, /return \{ ok: false, error: 'root not allowed' \};/, 'anything else is refused');
  assert.doesNotMatch(IX.slice(IX.indexOf('const fsRootSources'), IX.indexOf('function fsRootRefused')), /harnessHome/, 'harnessHome as a whole is not a root');
});
test('wiring F5: kg:ingestFiles refuses a path outside the roots before ingesting it', () => {
  const at = IX.indexOf("ipcMain.handle('kg:ingestFiles'");
  const body = IX.slice(at, IX.indexOf('\n});', at));
  assert.ok(body.indexOf('pathAllowed(srcPath, roots)') !== -1 && body.indexOf('pathAllowed(srcPath, roots)') < body.indexOf('knowledge.ingestFile('));
  assert.ok(roots.rootAllowed(path.join(cwd, 'src/a.ts'), ALLOWED));
  assert.equal(roots.rootAllowed(path.join(home, '.claude/creds.json'), ALLOWED), false);
});

// ── the credential deny-list: inside ANY root (one agent's cwd is all of $HOME)
// Synthetic fixtures only: a fake home under the temp dir, fake contents.
const fakeHome = path.join(base, 'fakehome');
const CRED_FILES = [
  '.ssh/id_ed25519', '.gnupg/secring.gpg', '.claude/settings.json', '.claude-alt/x.json', '.codex/config.toml',
  '.kimi/k.json', '.kimi-code/k.json', '.aws/credentials', '.opencode/o.json', '.gemini/g.json', '.gemini-hive/g.json',
  '.netrc', '.git-credentials', '.claude.json', '.credentials.json', 'work/auth.json', 'keys/server.pem',
  '.config/someapp/credentials.json', '.config/gcloud/legacy/credentials.db'
];
const ALLOWED_LOOKALIKES = ['ssh-notes.md', 'authors.json', 'credentials-guide.md', '.config/app/settings.json', 'claude/readme.md', 'pem-files.txt'];
for (const f of [...CRED_FILES, ...ALLOWED_LOOKALIKES]) {
  fs.mkdirSync(path.dirname(path.join(fakeHome, f)), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, f), 'synthetic');
}
const HOME_ROOTS = roots.allowedRoots({ hiveRoot: () => null, registryCwds: () => [fakeHome], ptyCwds: () => [], rosterCwds: () => [] });

test('deny-list NEGATIVE: with a whole-$HOME cwd as root, every credential class is refused — read, list, write, ingest', async () => {
  assert.ok(roots.rootAllowed(fakeHome, HOME_ROOTS), 'the $HOME-like root itself is a root');
  for (const f of CRED_FILES) {
    assert.equal(fsm.safeJoin(fakeHome, f), null, `safeJoin must refuse ${f}`);
    assert.equal((await fsm.readFileText(fakeHome, f)).ok, false, `readFile must refuse ${f}`);
    assert.equal(roots.pathAllowed(path.join(fakeHome, f), HOME_ROOTS), false, `kg ingest must refuse ${f}`);
  }
  assert.equal((await fsm.listDir(fakeHome, '.ssh')).ok, false, 'no listing inside .ssh');
  assert.equal((await fsm.listDir(path.join(fakeHome, '.ssh'), '')).ok, false, 'nor with .ssh itself as the root');
  assert.equal((await fsm.writeFileText(fakeHome, '.ssh/authorized_keys', 'x')).ok, false);
  assert.equal(fs.existsSync(path.join(fakeHome, '.ssh/authorized_keys')), false);
});
test('deny-list: look-alike names that are NOT credential locations stay readable', async () => {
  for (const f of ALLOWED_LOOKALIKES) {
    assert.equal((await fsm.readFileText(fakeHome, f)).ok, true, `${f} must stay readable`);
  }
  assert.equal((await fsm.listDir(fakeHome, '')).ok, true, 'listing $HOME shows names, it reads nothing');
});
test('deny-list NEGATIVE: a symlink from inside a valid root to a .ssh is refused (checked AFTER realpath)', async () => {
  fs.symlinkSync(path.join(fakeHome, '.ssh'), path.join(cwd, 'innocent'));
  fs.symlinkSync(path.join(fakeHome, '.ssh', 'id_ed25519'), path.join(fakeHome, 'notes.txt'));
  assert.equal((await fsm.readFileText(cwd, 'innocent/id_ed25519')).ok, false, 'via a dir link, from another root');
  assert.equal((await fsm.readFileText(fakeHome, 'notes.txt')).ok, false, 'via a file link with a harmless name');
});
test('deny-list: every refusal reaches the log hook; the hook never decides', () => {
  const seen = [];
  fsm.setCredentialRefusalLog((p, seg) => { seen.push(seg); throw new Error('a broken logger'); });
  try {
    assert.equal(fsm.safeJoin(fakeHome, '.aws/credentials'), null);
    assert.deepEqual(seen, ['.aws']);
  } finally { fsm.setCredentialRefusalLog(null); }
});
test('wiring: main logs credential refusals and kg:ingestFiles uses pathAllowed (root AND deny-list)', () => {
  assert.match(IX, /setCredentialRefusalLog\(\(path, segment\) =>/);
  assert.match(IX, /kind: 'fs-credential-refused'/);
  const at = IX.indexOf("ipcMain.handle('kg:ingestFiles'");
  assert.ok(IX.slice(at, IX.indexOf('\n});', at)).includes('pathAllowed(srcPath, roots)'));
});
