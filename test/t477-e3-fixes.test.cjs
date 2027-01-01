'use strict';

/**
 * t-477 E3 fix: the two blockers from Oscar's review of d28aef3, and the cheap
 * hardening. Every failing input from that review is a regression test here, and
 * each guard has its own negative control (listed in the fix commit).
 *
 *   1. EXPORT: memory.md and board.md were read through hive.memory()/board(), which
 *      follow a symlink, so a memory.md linked to the agent's own .codex/auth.json
 *      carried its tokens into the package. The export now reads through main's
 *      readFloorExportContent: a link anywhere below the hive, a non-plain file, or a
 *      real path outside the hive refuses the WHOLE export.
 *   2. SECRET SCAN: a JWT, an rt_ refresh token and a refresh-token key written
 *      inside text were not credential-shaped, on export or on import.
 *   3. MERGE ("Sumar") overwrote anything of 200 characters or fewer; it now keeps
 *      anything that is not empty and not byte-equal to its seed.
 *   4. HARDENING: the agents/ folder is checked by real path, not lexically; every
 *      open of a target refuses a symlink by itself (O_NOFOLLOW); the ".." check on
 *      ids is pinned.
 *
 * Fixtures are SYNTHETIC: the "auth.json" here is written by this test, and holds
 * credential SHAPES only. No real credential file is read.
 *
 * NOT PROVEN: the IPC through a real Electron main (the handlers are called
 * directly); O_NOFOLLOW's race window itself (it is pinned in the source, since a
 * swap between two syscalls cannot be staged reliably in a test).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const F = loadTs('src/shared/floorPackage.ts');
const MB = loadTs('src/main/floorBackup.ts');
const MC = loadTs('src/main/floorContent.ts');
const { codedText } = loadTs('src/shared/codedError.ts');
// t-590 S11: a refusal is a code now; `en` renders it through en.json, as main does before it answers.
const en = (e) => codedText(loadTs('src/main/i18n.ts').mainT, F.FLOOR_ERRORS_NS, e);
const CATS = { characters: new Set(['jim']), accents: new Set(['sky']) };
const agent = (id) => ({ id, name: id.toUpperCase(), character: 'jim', accent: 'sky', description: `job of ${id}` });

// Synthetic credential shapes (base64url of "synthetic-…"), never a real token.
const JWT = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzeW50aGV0aWMtdXNlciJ9.c3ludGhldGljLXNpZ25hdHVyZQ';
const RT = 'rt_c3ludGhldGljUmVmcmVzaFRva2VuMDAx';
const FAKE_AUTH = JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: JWT, access_token: JWT, refresh_token: RT, account_id: 'synthetic' } }, null, 2);

function home(t) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'md-e3fix-'));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  const root = path.join(h, 'hive');
  fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
  const put = (rel, s) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); return p; };
  return { h, root, put, deps: { hiveRoot: () => root, backupDir: () => path.join(h, 'roster-backups'), appendTasks: () => 0 } };
}

// ── 1. export ────────────────────────────────────────────────────────────────

test('EXPORT: a memory.md linked to the agent\'s own .codex/auth.json refuses the WHOLE export, and no token leaves', (t) => {
  const { root, put, deps } = home(t);
  put('agents/a1/.codex/auth.json', FAKE_AUTH);
  fs.symlinkSync(path.join('.codex', 'auth.json'), path.join(root, 'agents', 'a1', 'memory.md'));
  put('agents/b2/memory.md', '# Memory — B (b2)\nnotes-b2');
  const r = MC.readFloorExportContent(deps, ['a1', 'b2'], { memories: true });
  assert.equal(r.ok, false, 'the export must refuse');
  assert.match(r.error, /refusing to export agents\/a1\/memory\.md/);
  const out = JSON.stringify(r);
  assert.ok(!out.includes(RT) && !out.includes(JWT), 'not a byte of the token comes back');
  // The same reader, on a plain memory, reads it: the refusal is about the link.
  assert.deepEqual(MC.readFloorExportContent(deps, ['b2'], { memories: true }), { ok: true, memories: [{ id: 'b2', text: '# Memory — B (b2)\nnotes-b2' }] });
});

test('EXPORT refuses a linked agent folder, a linked board.md and a board that is a folder; a missing memory is simply absent', (t) => {
  {
    const { h, root, deps } = home(t);
    const elsewhere = path.join(h, 'elsewhere');
    fs.mkdirSync(elsewhere); fs.writeFileSync(path.join(elsewhere, 'memory.md'), FAKE_AUTH);
    fs.symlinkSync(elsewhere, path.join(root, 'agents', 'a1'));
    const r = MC.readFloorExportContent(deps, ['a1'], { memories: true });
    assert.equal(r.ok, false, 'a plain memory.md inside a LINKED agent folder is outside the hive');
    assert.ok(!JSON.stringify(r).includes(RT));
  }
  {
    const { h, root, deps } = home(t);
    fs.writeFileSync(path.join(h, 'secret.txt'), FAKE_AUTH);
    fs.symlinkSync(path.join(h, 'secret.txt'), path.join(root, 'board.md'));
    const r = MC.readFloorExportContent(deps, [], { board: true });
    assert.equal(r.ok, false); assert.match(r.error, /board\.md/);
  }
  {
    const { root, deps } = home(t);
    fs.mkdirSync(path.join(root, 'board.md'));
    assert.equal(MC.readFloorExportContent(deps, [], { board: true }).ok, false, 'a folder is not a plain file');
  }
  {
    const { put, deps } = home(t);
    put('board.md', '# Hive board\nplan');
    assert.deepEqual(MC.readFloorExportContent(deps, ['nobody-1'], { memories: true, board: true }), { ok: true, memories: [], board: '# Hive board\nplan' });
    assert.equal(MC.readFloorExportContent(deps, ['../x'], { memories: true }).ok, false, 'an id that is a path is refused');
  }
});

test('EXPORT is wired through the guarded reader; hive.memory()/board() keep working as before for everyone else', () => {
  const handlers = {};
  MC.registerFloorContentIpc({ ipcMain: { handle: (c, fn) => { handlers[c] = fn; } }, hiveRoot: () => null, backupDir: () => null, appendTasks: () => 0 });
  assert.deepEqual(Object.keys(handlers).sort(), ['floor:applyContent', 'floor:readContent']);
  assert.match(read('src/preload/index.ts'), /floorReadContent: \(ids: string\[\], parts: \{ memories\?: boolean; board\?: boolean \}\): Promise<FloorExportRead> =>\s*ipcRenderer\.invoke\('floor:readContent', ids, parts\)/);
  const sec = code('src/renderer/src/components/FloorBackupSection.tsx');
  const exp = sec.slice(sec.indexOf('const exportFloor'), sec.indexOf('const importFloor'));
  assert.match(exp, /if \('error' in picked\) \{\s*setMsg\(t\('floorBackup\.exportFailed', \{ error: picked\.error \}\)\);\s*return;/, 'a refused read stops the export, with the reason');
  const hive = read('src/main/hive.ts');
  assert.match(hive, /memory\(id: string\): string \{\n    const p = join\(this\.agentDir\(id\), 'memory\.md'\);\n    return existsSync\(p\) \? readFileSync\(p, 'utf8'\) : '';/);
  assert.match(hive, /return root && existsSync\(join\(root, 'board\.md'\)\) \? readFileSync\(join\(root, 'board\.md'\), 'utf8'\) : '';/);
});

// ── 2. the secret scan ───────────────────────────────────────────────────────

test('SECRET SCAN, second layer: a JWT, an rt_ refresh token or a refresh-token key in TEXT refuses the export and rejects the import', () => {
  const pkgWith = (text) => F.buildFloorPackage({ agents: [agent('a1')], archived: [], appVersion: 'x', platform: 'linux', now: new Date(0), content: { memories: [{ id: 'a1', text }] } });
  for (const [name, text] of [
    ['the linked auth.json, as text', FAKE_AUTH],
    ['a bare JWT', `note ${JWT}`],
    ['a bare rt_ refresh token', `note ${RT}`],
    ['a refresh_token key', 'config: "refresh_token": "opaque-value"'],
    ['a refreshToken key', 'refreshToken=opaque']
  ]) {
    const json = JSON.stringify(pkgWith(text));
    assert.match(MB.checkPackageText(json) ?? 'WRITTEN', /secret-shaped/, `export: ${name}`);
    const back = F.parseFloorPackage(json, CATS);
    assert.equal(back.ok, false, `import accepted ${name}`);
    assert.match(en(back.error), /REJECTED/, name);
    const main = F.checkContentPayload({ memories: [{ id: 'a1', text }], tasks: [] });
    assert.equal(main.ok, false, `main's re-check accepted ${name}`);
  }
  for (const prose of ['the refresh token expired again', 'eyJ is how a JWT starts', 'start_the_long_process_name_here', 'report: rt_short']) {
    assert.equal(MB.checkPackageText(JSON.stringify(pkgWith(prose))), null, `not a credential: ${prose}`);
  }
});

// ── 3. merge ─────────────────────────────────────────────────────────────────

test('MERGE ("Sumar") keeps anything that is not empty and not its seed: a 75-character hand-written board is KEPT', (t) => {
  const { root, put, deps } = home(t);
  const mine = 'Goal: ship the floor import by Friday. Owner: Nicolas. Do NOT touch prod!!\n';
  assert.equal(mine.length, 75);
  const board = put('board.md', mine);
  const r = MC.applyFloorContent(deps, { memories: [], board: 'IMPORTED', tasks: [] }, 'merge');
  assert.equal(fs.readFileSync(board, 'utf8'), mine);
  assert.deepEqual(r.kept, ['board.md']);
  assert.equal(r.board, false);
  fs.writeFileSync(board, MC.BOARD_SEED);
  const s = MC.applyFloorContent(deps, { memories: [], board: 'IMPORTED', tasks: [] }, 'merge');
  assert.equal(fs.readFileSync(board, 'utf8'), 'IMPORTED', 'the bare seed is not content');
  assert.equal(s.backups.length, 1, 'and it is still backed up first');
  const seed = (name, id) => `# Memory — ${name} (${id})${MC.MEMORY_SEED_TAIL}`;
  put('agents/s1/memory.md', seed('Stanley', 's1'));
  put('agents/n1/memory.md', 'short but mine');
  put('agents/x1/memory.md', seed('Other', 'x2'));
  put('agents/w1/memory.md', '  \n');
  const m = MC.applyFloorContent(deps, { memories: ['s1', 'n1', 'x1', 'w1'].map((id) => ({ id, text: `PKG-${id}` })), tasks: [] }, 'merge');
  assert.deepEqual([...m.memories].sort(), ['s1', 'w1'], 'its own seed and a blank file are replaced');
  assert.deepEqual([...m.kept].sort(), ['memory of n1', 'memory of x1'], 'a short note, and another id\'s seed, are content');
  assert.equal(fs.readFileSync(path.join(root, 'agents', 'n1', 'memory.md'), 'utf8'), 'short but mine');
});

test('the seeds are hive.ts\'s own, byte for byte', () => {
  const hive = read('src/main/hive.ts');
  const lit = (s) => JSON.stringify(s).slice(1, -1);
  assert.ok(hive.includes(`writeFileSync(board, '${lit(MC.BOARD_SEED)}', 'utf8');`), 'the board seed (ensureHive)');
  assert.ok(hive.includes('`# Memory — ${meta.name} (${meta.id})' + lit(MC.MEMORY_SEED_TAIL) + '`'), 'the memory seed (ensureAgent)');
});

// ── 4. hardening ─────────────────────────────────────────────────────────────

test('IMPORT: a hive whose agents/ folder is a link writes NOTHING outside the hive (real path, not a lexical check)', (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'md-e3fix-agents-'));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  const root = path.join(h, 'hive');
  const outside = path.join(h, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, 'agents'));
  const r = MC.applyFloorContent({ hiveRoot: () => root, backupDir: () => path.join(h, 'b'), appendTasks: () => 0 }, { memories: [{ id: 'a4', text: 'x' }], tasks: [] }, 'merge');
  assert.deepEqual(r.memories, []);
  assert.deepEqual(fs.readdirSync(outside), [], 'not a file, not even a folder, outside the hive');
  assert.match(r.problems.join(' '), /agents folder is a link/);
});

test('an id with ".." in it is refused even where it would be a harmless name (the ".." check, pinned)', () => {
  assert.match(en(F.contentFrom({ memories: [{ id: 'a..b', text: 'x' }] }, null)), /not a safe folder name/);
});

test('every open of a target refuses a symlink by itself (O_NOFOLLOW): no lstat-then-write gap', () => {
  const mc = code('src/main/floorContent.ts');
  assert.match(mc, /const NOFOLLOW = FS\.O_NOFOLLOW \?\? 0;/);
  assert.equal(mc.split('| NOFOLLOW').length - 1, 2, 'the read AND the write');
  assert.doesNotMatch(mc, /writeFileSync\(target/, 'no target is written by path any more');
});

// t-2155: the source-text check above pins that NOFOLLOW is composed into both opens, but never
// proves the flag actually does anything at runtime. O_NOFOLLOW is POSIX-only (undefined in
// fs.constants on win32, where floorContent.ts's own `?? 0` already makes it a no-op by design,
// so there is nothing to confirm there) -- on Linux/macOS, confirm the exact flag combination
// writePlain() uses for an OVERWRITE (O_CREAT | O_TRUNC | O_WRONLY | O_NOFOLLOW) really does
// refuse a symlink with ELOOP, closing the TOCTOU window the comment above describes.
test('O_NOFOLLOW really refuses a symlink at open-time (ELOOP), the overwrite flag combo', { skip: process.platform === 'win32' && 'O_NOFOLLOW is undefined on win32; floorContent.ts already treats it as a no-op there' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2155-nofollow-'));
  const real = path.join(dir, 'real.md');
  fs.writeFileSync(real, 'hi');
  const link = path.join(dir, 'link.md');
  fs.symlinkSync(real, link);
  const FSC = fs.constants;
  const overwriteFlags = FSC.O_CREAT | FSC.O_TRUNC | FSC.O_WRONLY | FSC.O_NOFOLLOW;
  assert.throws(() => fs.closeSync(fs.openSync(link, overwriteFlags, 0o666)), /ELOOP/, 'a symlink must be refused, not followed');
  // The real, non-symlink target is untouched by that refusal.
  assert.equal(fs.readFileSync(real, 'utf8'), 'hi');
});
