'use strict';

/**
 * FLOOR BACKUP/RESTORE, STAGE 3 (t-477 E3; Jim §6 "el contenido viaja", D1 approved
 * by Nicolás): each agent's memory.md, board.md and tasks.json can travel — each
 * its own opt-in, all OFF by default.
 *
 * What the card asks for: opt-in and off by default · export by whitelist (a card's
 * Slack thread and webhook tokenHash never travel) · the import is untrusted (shape,
 * caps, ids that are folder names, a memory only for an agent the package carries,
 * a secret rejects the WHOLE package) · a restore never overwrites an existing
 * memory or board without a backup (merge keeps it; replace backs it up first) ·
 * cards come in under new ids.
 *
 * WHAT THIS DOES NOT PROVE: any of it on screen (the boxes and messages have not
 * been seen rendered); the IPC through a real Electron main (the handler function
 * is driven directly, the ledger dep is faked); hive.writeTasks' own merge/commit
 * with imported cards (index.ts's appendTasks is pinned as text, not run);
 * MemPalace re-mining an imported memory; an imported agent booting and reading
 * its memory; the first-run wizard carrying content (it does not — stage 3 lives
 * in Settings only).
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

const CATS = { characters: new Set(['jim', 'pam']), accents: new Set(['sky', 'mint']) };
const LEAK = 'sk-ant-api03-LEAKLEAKLEAKLEAKLEAK';
const agent = (id) => ({ id, name: id.toUpperCase(), character: 'jim', accent: 'sky', description: `job of ${id}` });
/** `a` comes before `b` in `s` — and BOTH are there (indexOf's -1 would pass a bare `<`). */
const before = (s, a, b, why) => {
  const i = s.indexOf(a), j = s.indexOf(b);
  assert.ok(i >= 0, `missing: ${a}`); assert.ok(j >= 0, `missing: ${b}`);
  assert.ok(i < j, why);
};
const LEDGER = { tasks: [
  { id: 't-1', title: 'First', description: 'd1', assignee: 'ana-1', status: 'doing', dependsOn: [], priority: 2, createdAt: '2026-09-01T00:00:00Z',
    humanQA: [{ q: 'ok?', a: 'yes', askedAt: '2026-09-01', extra: 'QA-EXTRA-9' }], result: 'r1',
    slack: { channel: 'C-SLACK-9', thread_ts: '1690.0001' }, webhook: { tokenHash: 'HASH-9' }, repo: 'REPO-X-9', commit: 'abc9' },
  { id: 't-2', title: 'Second', status: 'todo', dependsOn: ['t-1', 't-outside'], priority: 1, createdAt: '2026-09-02' },
  { title: 'no id' }
] };
const SRC = () => ({
  memories: [{ id: 'ana-1', text: '# Memory — ANA\nnotes-ana-7' }, { id: 'ghost-9', text: 'GHOST-MEMORY' }, { id: 'ben-2', text: '' }],
  board: '# Board\nplan-7',
  tasks: LEDGER
});
const withContent = (content) => F.buildFloorPackage({ agents: [agent('ana-1'), agent('ben-2')], archived: [], appVersion: '0.4.646', platform: 'linux', now: new Date(0), content });
const parse = (pkg) => F.parseFloorPackage(typeof pkg === 'string' ? pkg : JSON.stringify(pkg), CATS);
const goodPkg = () => withContent(F.pickFloorContent(SRC(), new Set(['ana-1', 'ben-2'])).content);

test('opt-in, all OFF by default: nothing ticked, nothing read, no content in the file', () => {
  const pkg = F.buildFloorPackage({ agents: [agent('ana-1')], archived: [], appVersion: 'x', platform: 'linux', now: new Date(0) });
  assert.equal('content' in pkg, false);
  assert.deepEqual(pkg.manifest.sections, ['floor']);
  const sec = code('src/renderer/src/components/FloorBackupSection.tsx');
  assert.match(sec, /const NO_PARTS: Record<FloorContentPart, boolean> = \{ memories: false, board: false, tasks: false \};/);
  assert.equal(sec.split('useState<Record<FloorContentPart, boolean>>(NO_PARTS)').length - 1, 2, 'the export boxes AND the import boxes start unticked');
  const exp = sec.slice(sec.indexOf('const exportFloor'), sec.indexOf('const importFloor'));
  before(exp, 'if (anyPart(include))', 'readFloorContent(include,', 'nothing is read unless a box is ticked');
  const rd = sec.slice(sec.indexOf('async function readFloorContent'), sec.indexOf('async function applyImportedContent'));
  assert.deepEqual([...rd.matchAll(/window\.cth\.(\w+)/g)].map((m) => m[1]).sort(), ['floorReadContent', 'hiveTasks'],
    "main's guarded export reader (memory.md, board.md) and the ledger's reader: nothing that lists or opens a folder, and never hiveMemory/hiveBoard, which follow links (E3 fix)");
  const imp = sec.slice(sec.indexOf('async function applyImportedContent'), sec.indexOf('export function FloorBackupSection'));
  assert.match(imp, /if \(!anyPart\(use\) \|\| !pkg\.content\) return null;/, 'an unticked import writes nothing');
});

test('export whitelist — presence and absence: a card keeps its work, never its Slack thread, webhook hash or extras; a memory only for an agent in the package', async (t) => {
  const picked = F.pickFloorContent(SRC(), new Set(['ana-1', 'ben-2']));
  assert.deepEqual(picked.tooBig, []);
  assert.equal(picked.dropped, 1, 'the card with no id is counted, not invented');
  const pkg = withContent(picked.content);
  assert.deepEqual(pkg.manifest.sections, ['floor', 'memories', 'board', 'tasks']);
  assert.deepEqual(pkg.content.memories, [{ id: 'ana-1', text: '# Memory — ANA\nnotes-ana-7' }], 'ghost (not in the package) and an empty memory stay out');
  assert.equal(pkg.content.board, '# Board\nplan-7');
  assert.deepEqual(pkg.content.tasks.map((c) => Object.keys(c).sort()), [
    ['assignee', 'createdAt', 'dependsOn', 'description', 'humanQA', 'id', 'priority', 'result', 'status', 'title'],
    ['createdAt', 'dependsOn', 'id', 'priority', 'status', 'title']
  ]);
  for (const c of pkg.content.tasks) for (const k of Object.keys(c)) assert.ok(F.FLOOR_TASK_FIELDS.includes(k), k);
  assert.deepEqual(pkg.content.tasks[0].humanQA, [{ q: 'ok?', a: 'yes', askedAt: '2026-09-01' }]);
  const text = JSON.stringify(pkg);
  for (const gone of ['C-SLACK-9', 'thread_ts', 'HASH-9', 'tokenHash', 'REPO-X-9', 'abc9', 'QA-EXTRA-9', 'GHOST-MEMORY']) assert.ok(!text.includes(gone), `${gone} reached the file`);

  // Through the real main save path, and back through the import.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-e3-save-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'o.mdfloor.json');
  const h = {};
  MB.registerFloorBackupIpc({ ipcMain: { handle: (c, fn) => { h[c] = fn; } }, saveDialog: async () => out, openDialog: async () => out, cwdStatus: () => ({ valid: true, issue: null }) });
  assert.equal((await h['floor:saveFile']({}, JSON.stringify(pkg), 'x.json')).ok, true);
  const back = parse(fs.readFileSync(out, 'utf8'));
  assert.equal(back.ok, true, back.error);
  assert.deepEqual(back.pkg.content, pkg.content, 'round trip: what the export wrote is what the import reads');

  // A memory holding a token-shaped value: the export refuses the WHOLE file.
  const leaky = withContent(F.pickFloorContent({ memories: [{ id: 'ana-1', text: `pasted ${LEAK}` }] }, new Set(['ana-1'])).content);
  const r = await h['floor:saveFile']({}, JSON.stringify(leaky), 'y.json');
  assert.equal(r.ok, false);
  assert.match(r.error, /secret-shaped/);
  // Over its cap: reported, never cut.
  const big = F.pickFloorContent({ memories: [{ id: 'ana-1', text: 'x'.repeat(F.CONTENT_CAP.memory + 1) }], board: 'b'.repeat(F.CONTENT_CAP.board + 1) }, new Set(['ana-1']));
  assert.deepEqual(big.tooBig.map(en), ['memory of ana-1', 'board.md']);
  assert.equal(big.content, undefined);
  // The builder re-checks whatever it is handed.
  assert.throws(() => withContent({ memories: [{ id: 'ana-1', text: 'x', path: '/etc' }] }), (e) => /exactly \{id, text\}/.test(en(e.coded)));
});

test('import is untrusted: every malformed part rejects the WHOLE package — shape, caps, ids, membership, secrets', () => {
  const good = goodPkg();
  assert.equal(parse(good).ok, true);
  const bad = (mut) => { const p = JSON.parse(JSON.stringify(good)); mut(p); return parse(p); };
  const cases = [
    ['an unknown part', (p) => { p.content.inbox = []; }, /content\.inbox is not a part/],
    ['a path as memory id', (p) => { p.content.memories[0].id = '../evil'; }, /not a safe folder name/],
    ['an absolute path as memory id', (p) => { p.content.memories[0].id = '/etc'; }, /not a safe folder name/],
    ['a memory for an agent not in the package', (p) => { p.content.memories[0].id = 'zed-9'; }, /no agent with that id in the package/],
    ['an extra key on a memory', (p) => { p.content.memories[0].path = 'agents/x/.codex/auth.json'; }, /exactly \{id, text\}/],
    ['two memories for one agent', (p) => { p.content.memories.push({ id: 'ana-1', text: 'again' }); }, /a second memory/],
    ['a memory over its cap', (p) => { p.content.memories[0].text = 'x'.repeat(F.CONTENT_CAP.memory + 1); }, /a memory is at most/],
    ['a board over its cap', (p) => { p.content.board = 'x'.repeat(F.CONTENT_CAP.board + 1); }, /a board is at most/],
    ['a board that is not text', (p) => { p.content.board = { md: 'x' }; }, /board is not text/],
    ['too many cards', (p) => { p.content.tasks = Array.from({ length: F.CONTENT_CAP.tasks + 1 }, (_, i) => ({ id: `c${i}`, title: 't', status: 'todo', dependsOn: [], priority: 0, createdAt: '' })); }, /at most 5000 cards/],
    ['a card field the export never writes (slack)', (p) => { p.content.tasks[0].slack = { channel: 'C1', thread_ts: '1' }; }, /slack is not a field/],
    ['a webhook hash on a card', (p) => { p.content.tasks[0].webhook = { tokenHash: 'h' }; }, /REJECTED|webhook is not a field/],
    ['a bad status', (p) => { p.content.tasks[0].status = 'archived'; }, /is not todo\/doing\/blocked\/done/],
    ['an assignee that is a path', (p) => { p.content.tasks[0].assignee = '../x'; }, /assignee is not an agent id/],
    ['an extra key in humanQA', (p) => { p.content.tasks[0].humanQA[0].by = 'x'; }, /humanQA\.by is not a field/],
    ['two cards with one id', (p) => { p.content.tasks.push(JSON.parse(JSON.stringify(p.content.tasks[0]))); }, /appears twice/],
    ['a token-shaped value inside a memory', (p) => { p.content.memories[0].text += ` ${LEAK}`; }, /REJECTED: .*secret-shaped/],
    ['a machine path key (configDir)', (p) => { p.content.memories[0].configDir = '/home/x/.claude-alt'; }, /REJECTED/],
    ['content that is a list', (p) => { p.content = [p.content]; }, /content is not an object/]
  ];
  for (const [name, mut, re] of cases) {
    const r = bad(mut);
    assert.equal(r.ok, false, `${name}: accepted`);
    assert.match(en(r.error), re, `${name}: ${en(r.error)}`);
  }
  assert.equal(parse({ ...good, content: null }).ok, true, 'content: null (Jim §2) means "no content"');
});

test('the import plan: each part only if ticked, memories only for agents this import added, cards under new ids', () => {
  const pkg = parse(goodPkg()).pkg;
  const none = F.planFloorContent(pkg, { use: {}, importedIds: new Set(['ana-1']), existingTaskIds: new Set(), stamp: 'S' });
  assert.deepEqual(none, { memories: [], tasks: [] }, 'unticked = nothing');
  const p = F.planFloorContent(pkg, { use: { memories: true, board: true, tasks: true }, importedIds: new Set(['ben-2']), existingTaskIds: new Set(['imp-S-t-1']), stamp: 'S' });
  assert.deepEqual(p.memories, [], 'ana-1 was already here, not added by this import — its memory is not written');
  assert.equal(p.board, '# Board\nplan-7');
  assert.deepEqual(p.tasks.map((c) => c.id), ['imp-S-2-t-1', 'imp-S-t-2'], 'new ids; a taken one gets another');
  assert.deepEqual(p.tasks[1].dependsOn, ['imp-S-2-t-1'], 'dependsOn follows the renumbering; a dependency outside the package is dropped');
  const q = F.planFloorContent(pkg, { use: { memories: true }, importedIds: new Set(['ana-1']), existingTaskIds: new Set(), stamp: 'S' });
  assert.deepEqual(q.memories.map((m) => m.id), ['ana-1']);
  assert.equal('board' in q, false);
});

function hiveFixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-e3-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  const backups = path.join(home, 'roster-backups');
  const mem = (id) => path.join(root, 'agents', id, 'memory.md');
  const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
  const OLD = '# Memory — OLD\n' + 'old notes that matter. '.repeat(20);
  put(mem('old-1'), OLD);
  put(mem('seed-1'), '# Memory — SEED (seed-1)\n\n_Append durable facts, decisions, and context below._\n');
  put(path.join(root, 'board.md'), '# Hive board\n' + 'the current plan. '.repeat(20));
  const outside = path.join(home, 'outside.md');
  fs.writeFileSync(outside, 'OUTSIDE-UNTOUCHED');
  fs.mkdirSync(path.join(root, 'agents', 'sym-1'), { recursive: true });
  fs.symlinkSync(outside, mem('sym-1'));
  const outDir = path.join(home, 'elsewhere');
  fs.mkdirSync(outDir);
  fs.symlinkSync(outDir, path.join(root, 'agents', 'symdir-1'));
  const appended = [];
  const commits = [];
  const deps = { hiveRoot: () => root, backupDir: () => backups, appendTasks: (ts) => { appended.push(...ts); return ts.length; }, commit: (m) => commits.push(m) };
  return { home, root, backups, mem, OLD, outside, outDir, deps, appended, commits };
}
const card = (id, over = {}) => ({ id, title: 'T', status: 'todo', dependsOn: [], priority: 0, createdAt: '', ...over });
const PLAN = (over = {}) => ({
  memories: [{ id: 'new-1', text: 'NEW-1' }, { id: 'old-1', text: 'PKG-OLD' }, { id: 'seed-1', text: 'PKG-SEED' }, { id: 'sym-1', text: 'PKG-SYM' }, { id: 'symdir-1', text: 'PKG-SYMDIR' }],
  board: 'PKG-BOARD',
  tasks: [card('imp-S-t-1')],
  ...over
});

test('main, merge: writes only where nothing real is there — an existing memory or board is KEPT; symlinks are not followed', (t) => {
  const f = hiveFixture(t);
  const r = MC.applyFloorContent(f.deps, PLAN(), 'merge');
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(f.mem('new-1'), 'utf8'), 'NEW-1', 'a new agent gets its memory');
  assert.equal(fs.readFileSync(f.mem('old-1'), 'utf8'), f.OLD, 'an existing memory is never overwritten by a merge');
  assert.match(fs.readFileSync(path.join(f.root, 'board.md'), 'utf8'), /^# Hive board/, 'nor the board');
  assert.deepEqual([...r.kept].sort(), ['board.md', 'memory of old-1']);
  assert.equal(fs.readFileSync(f.mem('seed-1'), 'utf8'), 'PKG-SEED', 'a bare seed is not "a memory"');
  assert.equal(r.backups.length, 1, '...and even the seed is backed up before it is replaced');
  assert.match(fs.readFileSync(r.backups[0], 'utf8'), /_Append durable facts/);
  assert.equal(fs.readFileSync(f.outside, 'utf8'), 'OUTSIDE-UNTOUCHED', 'a symlinked memory.md is not followed');
  assert.deepEqual(fs.readdirSync(f.outDir), [], 'nor a symlinked agent folder');
  assert.equal(r.problems.length, 2, r.problems.join(' | '));
  assert.deepEqual([...r.memories].sort(), ['new-1', 'seed-1']);
  assert.equal(r.tasks, 1);
  assert.deepEqual(f.appended.map((c) => c.id), ['imp-S-t-1']);
  assert.equal(f.commits.length, 1);
});

test('main, replace: an existing memory or board is overwritten only AFTER its backup (0600, in the append-only folder)', (t) => {
  const f = hiveFixture(t);
  const boardBefore = fs.readFileSync(path.join(f.root, 'board.md'), 'utf8');
  const r = MC.applyFloorContent(f.deps, PLAN({ memories: [{ id: 'old-1', text: 'PKG-OLD' }] }), 'replace');
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(f.mem('old-1'), 'utf8'), 'PKG-OLD');
  assert.equal(fs.readFileSync(path.join(f.root, 'board.md'), 'utf8'), 'PKG-BOARD');
  assert.equal(r.backups.length, 2);
  const texts = r.backups.map((b) => fs.readFileSync(b, 'utf8'));
  assert.ok(texts.includes(f.OLD) && texts.includes(boardBefore), 'the backups hold exactly what was there');
  for (const b of r.backups) {
    assert.equal(path.dirname(b), f.backups);
    // t-2155: NTFS has no real group/other permission bits; mode:0o600 on writeFileSync is a
    // no-op there, same family as chmod 0o000 not restricting reads on win32 (t-2154/t2085).
    if (process.platform !== 'win32') assert.equal(fs.statSync(b).mode & 0o077, 0, 'written private (0600)');
    assert.match(path.basename(b), /^pre-restore-(memory-old-1|board)-.*\.md$/);
  }
  // No backup folder → nothing that has content is overwritten.
  const g = hiveFixture(t);
  const r2 = MC.applyFloorContent({ ...g.deps, backupDir: () => null }, PLAN({ memories: [{ id: 'old-1', text: 'PKG-OLD' }], tasks: [] }), 'replace');
  assert.equal(fs.readFileSync(g.mem('old-1'), 'utf8'), g.OLD);
  assert.match(r2.problems.join(' '), /no backup folder, left alone/);
});

test('main re-checks the plan as untrusted: a bad id, a secret, an unknown field or mode writes NOTHING', (t) => {
  const f = hiveFixture(t);
  const snapshot = () => JSON.stringify([fs.readdirSync(path.join(f.root, 'agents')).sort(), fs.readFileSync(path.join(f.root, 'board.md'), 'utf8')]);
  const s0 = snapshot();
  for (const [name, payload, mode, re] of [
    ['a path as id', PLAN({ memories: [{ id: '../../escape', text: 'x' }] }), 'merge', /not a safe folder name/],
    ['a secret', PLAN({ board: `b ${LEAK}` }), 'merge', /REJECTED/],
    ['an unknown part', { ...PLAN(), inbox: [] }, 'merge', /content\.inbox is not a part/],
    ['a card field the export never writes', PLAN({ tasks: [card('x', { slack: { channel: 'c' } })] }), 'merge', /slack is not a field/],
    ['an unknown mode', PLAN(), 'overwrite', /unknown import mode/],
    ['not an object', 'rm -rf /', 'merge', /not a content plan/]
  ]) {
    const r = MC.applyFloorContent(f.deps, payload, mode);
    assert.equal(r.ok, false, name);
    assert.match(en(r.error), re, `${name}: ${en(r.error)}`);
  }
  assert.equal(snapshot(), s0, 'nothing was written');
  assert.deepEqual(f.appended, []);
  assert.deepEqual(f.commits, []);
  assert.ok(!fs.existsSync(path.join(f.home, 'escape')));
  assert.ok(!fs.existsSync(f.backups), 'not even a backup');
});

test('wired in that order: agents first, then content; replace writes content inside apply, after the floor backup; main registered', () => {
  const sec = code('src/renderer/src/components/FloorBackupSection.tsx');
  const cf = sec.slice(sec.indexOf('const confirm = async'), sec.indexOf('const confirmReplace'));
  before(cf, 'importRestorableAgents(records', "applyImportedContent(plan.loaded.pkg, use, new Set(added), 'merge')", 'memories only for the agents just added');
  const cr = sec.slice(sec.indexOf('const confirmReplace'), sec.indexOf('const settingsCount'));
  before(cr, 'backup: () => window.cth.floorPreRestoreBackup(', 'apply: async () => {', 'the floor backup comes first');
  before(cr, 'replaceRestorableAgents(records', "applyImportedContent(plan.loaded.pkg, use, new Set(records.map((a) => a.id)), 'replace')", 'content after the agents, inside apply');
  const idx = code('src/main/index.ts');
  assert.match(idx, /registerFloorContentIpc\(\{\s*ipcMain,\s*hiveRoot: \(\) => hive\.root\(\),/);
  assert.match(idx, /appendTasks: \(incoming\) => \{[\s\S]*?!taken\.has\(t\.id\)[\s\S]*?hive\.writeTasks\(\[\.\.\.current, \.\.\.fresh\]\)/, 'a card whose id is taken is never overwritten');
  assert.match(read('src/preload/index.ts'), /floorApplyContent: \(plan: FloorContentPlan, mode: FloorContentMode\): Promise<FloorContentResult> =>\s*ipcRenderer\.invoke\('floor:applyContent', plan, mode\)/);
  const mc = code('src/main/floorContent.ts');
  assert.doesNotMatch(mc, /readdir|opendir|\.codex|child_process|execSync|spawn/, 'no directory walk, nothing executed');
  assert.equal(mc.split('readFileSync(').length - 1, 1, 'every read goes through readPlain: no-follow, plain files only (E3 fix)');
  assert.match(mc, /flag: 'wx'/);
});
