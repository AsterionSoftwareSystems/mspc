'use strict';

/**
 * t-496: delete an agent directly, next to archive (Nicolás: getting rid of an
 * agent was too cumbersome). What this pins:
 *   - god and the prep assistant are never deletable (main AND the flow);
 *   - a path-traversal id is refused before anything runs;
 *   - the roster backup happens BEFORE the removal, and no backup = no removal;
 *   - the hive folder goes only when ticked, only inside agents/<id>, never
 *     through a symlink, and never its engine config homes (.codex, .claude);
 *   - a live agent whose kill fails is not deleted (the t-494 checked kill);
 *   - the registry entry, and nothing else, leaves registry.json;
 *   - the wiring at the IPC, the preload bridge, the store and the three sites.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};
const loadTs = require('./load-ts.cjs');
const { deleteAgentRecord, previewAgentDelete, isSafeAgentId } = loadTs('src/main/agentDelete.ts');
const { deleteAgentFlow } = loadTs('src/renderer/src/components/deleteAgentFlow.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (code) => JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

function floor() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-delete-'));
  const hive = path.join(home, 'hive');
  const a1 = path.join(hive, 'agents', 'jim-1');
  fs.mkdirSync(path.join(a1, 'inbox', '.done'), { recursive: true });
  fs.writeFileSync(path.join(a1, 'memory.md'), '# Memory');
  fs.writeFileSync(path.join(a1, 'inbox', 'm.json'), '{}');
  fs.mkdirSync(path.join(a1, '.codex', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(a1, '.codex', 'auth.json'), '{}');
  fs.mkdirSync(path.join(a1, '.claude', 'skills'), { recursive: true });
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
  fs.symlinkSync(outside, path.join(a1, 'link'), 'dir');
  const a2 = path.join(hive, 'agents', 'pam-2');
  fs.mkdirSync(a2, { recursive: true });
  fs.writeFileSync(path.join(a2, 'memory.md'), '# Pam');
  const log = [];
  const registry = { godId: 'michael', agents: { michael: { isGod: true }, 'jim-1': {}, 'pam-2': {}, asst: { isAssistant: true } } };
  let backupWorks = true;
  const deps = {
    hiveRoot: () => hive,
    registry: () => registry,
    removeRegistryEntry: (id) => { log.push(`registry ${id}`); delete registry.agents[id]; },
    backupNow: (reason) => { log.push(`backup ${reason}`); return backupWorks ? path.join(home, 'roster-backups', 'r.json') : null; }
  };
  return { home, hive, a1, a2, outside, log, registry, deps, failBackup: () => { backupWorks = false; } };
}

test('god and the prep assistant are not deletable, in main or in the flow', async () => {
  const f = floor();
  for (const id of ['michael', 'asst']) {
    const r = deleteAgentRecord(f.deps, id, true);
    assert.equal(r.ok, false, `${id} must be refused`);
    assert.equal(previewAgentDelete(f.deps, id).ok, false);
  }
  assert.deepEqual(f.log, [], 'nothing ran: no backup, no registry change');
  for (const agent of [{ id: 'michael', name: 'Michael', isGod: true, ptyId: 'p' }, { id: 'asst', name: 'Asst', isAssistant: true, ptyId: 'p' }]) {
    const calls = [];
    const r = await deleteAgentFlow(agent, { deleteFolder: true }, {
      killPty: async () => { calls.push('kill'); return { ok: true }; },
      disposeTerminal: () => calls.push('dispose'),
      deleteRecord: async () => { calls.push('record'); return { ok: true }; },
      removeFromStore: () => calls.push('store')
    });
    assert.equal(r.ok, false);
    assert.equal(r.stage, 'protected');
    assert.deepEqual(calls, [], 'refused before its terminal is even touched');
  }
});

test('a path-traversal id is refused before anything runs', () => {
  const f = floor();
  for (const id of ['../outside', '..', 'a/b', 'jim-1/../pam-2', '.hidden', '', 'a\\b', 5, null]) {
    assert.equal(isSafeAgentId(id), false, `${JSON.stringify(id)} is not a safe folder name`);
    assert.equal(deleteAgentRecord(f.deps, id, true).ok, false);
  }
  assert.deepEqual(f.log, []);
  assert.ok(exists(path.join(f.outside, 'keep.txt')));
});

test('the backup happens before the removal, and no backup means nothing is removed', () => {
  const f = floor();
  const r = deleteAgentRecord(f.deps, 'jim-1', false);
  assert.equal(r.ok, true);
  assert.deepEqual(f.log, ['backup delete-agent', 'registry jim-1'], 'backup first, then the registry');
  assert.equal(r.folderRemoved, false);
  assert.ok(exists(path.join(f.a1, 'memory.md')), 'not ticked: the folder stays whole');

  const g = floor();
  g.failBackup();
  const r2 = deleteAgentRecord(g.deps, 'jim-1', true);
  assert.equal(r2.ok, false);
  assert.match(r2.error, /could not be backed up/);
  assert.deepEqual(g.log, ['backup delete-agent'], 'no registry removal after a failed backup');
  assert.ok(exists(path.join(g.a1, 'memory.md')), 'and the folder is untouched');
});

test('ticked: only agents/<id> goes, through no symlink, and its engine config stays', () => {
  const f = floor();
  const pre = previewAgentDelete(f.deps, 'jim-1');
  assert.deepEqual(pre, { ok: true, folder: f.a1, kept: ['.codex', '.claude'] });
  const r = deleteAgentRecord(f.deps, 'jim-1', true);
  assert.equal(r.ok, true);
  assert.equal(r.folderRemoved, true);
  assert.deepEqual(r.kept.sort(), ['.claude', '.codex']);
  assert.ok(!exists(path.join(f.a1, 'memory.md')), 'memory goes');
  assert.ok(!exists(path.join(f.a1, 'inbox')), 'the inbox goes');
  assert.ok(!exists(path.join(f.a1, 'link')), 'a link inside goes');
  assert.ok(exists(path.join(f.outside, 'keep.txt')), 'but never what it points at');
  assert.ok(exists(path.join(f.a1, '.codex', 'auth.json')), 'the codex home stays');
  assert.ok(exists(path.join(f.a1, '.claude', 'skills')), 'the claude folder stays');
  assert.ok(exists(path.join(f.a2, 'memory.md')), 'a sibling agent is untouched');

  const g = floor();
  fs.rmSync(path.join(g.a1, '.codex'), { recursive: true });
  fs.rmSync(path.join(g.a1, '.claude'), { recursive: true });
  assert.equal(deleteAgentRecord(g.deps, 'jim-1', true).ok, true);
  assert.ok(!exists(g.a1), 'with nothing to keep, the folder itself goes');
});

test('an agent folder that is a symlink is refused, and its target is untouched', () => {
  const f = floor();
  fs.symlinkSync(f.outside, path.join(f.hive, 'agents', 'evil'), 'dir');
  f.registry.agents.evil = {};
  const r = deleteAgentRecord(f.deps, 'evil', true);
  assert.equal(r.ok, false);
  assert.deepEqual(f.log, [], 'refused before the backup and the registry');
  assert.ok(exists(path.join(f.outside, 'keep.txt')));
  assert.equal(previewAgentDelete(f.deps, 'evil').folder, null, 'and it is never offered');
});

function flowHarness(killAnswer, recordAnswer = { ok: true, backup: '/b.json', folderRemoved: false }) {
  const calls = [];
  const deps = {
    killPty: async (p) => { calls.push(`kill ${p}`); return killAnswer; },
    disposeTerminal: (p) => calls.push(`dispose ${p}`),
    deleteRecord: async (id, withFolder) => { calls.push(`record ${id} ${withFolder}`); return recordAnswer; },
    removeFromStore: (id) => calls.push(`store ${id}`)
  };
  return { calls, deps };
}

test('a live agent whose kill fails is not deleted, and the agent is named', async () => {
  const { calls, deps } = flowHarness({ ok: false, error: 'EPERM' });
  const r = await deleteAgentFlow({ id: 'jim-1', name: 'Jim', ptyId: 'pty-jim' }, { deleteFolder: true }, deps);
  assert.deepEqual(r, { ok: false, stage: 'kill', error: 'EPERM' });
  assert.deepEqual(calls, ['kill pty-jim'], 'no record deletion, no store removal');
  assert.match(read('src/renderer/src/components/DeleteAgentModal.tsx'), /t\('deleteAgent\.killFailed', \{ name: agent\.name, error: r\.error \}\)/);
});

test('the flow: kill, dispose, delete the record, then leave the store; a gone PTY is no refusal', async () => {
  const a = flowHarness({ ok: true });
  assert.equal((await deleteAgentFlow({ id: 'jim-1', name: 'Jim', ptyId: 'pty-jim' }, { deleteFolder: false }, a.deps)).ok, true);
  assert.deepEqual(a.calls, ['kill pty-jim', 'dispose pty-jim', 'record jim-1 false', 'store jim-1']);

  const b = flowHarness({ ok: false, error: 'no pty: pty-jim' });
  assert.equal((await deleteAgentFlow({ id: 'jim-1', name: 'Jim', ptyId: 'pty-jim' }, { deleteFolder: true }, b.deps)).ok, true);

  const c = flowHarness({ ok: true }, { ok: false, error: 'the roster could not be backed up, so nothing was deleted' });
  const r = await deleteAgentFlow({ id: 'kev', name: 'Kevin' }, { deleteFolder: false }, c.deps);
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'record');
  assert.deepEqual(c.calls, ['record kev false'], 'an archived agent has no terminal to stop, and a refused record stays in the store');
});

test('hive.removeAgentRecord drops only that registry entry and never the folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-delete-hive-'));
  const root = path.join(home, 'hive');
  fs.mkdirSync(path.join(root, 'agents', 'jim-1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'agents', 'jim-1', 'memory.md'), '# Jim');
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify({
    godId: 'michael',
    agents: { michael: { id: 'michael', name: 'Michael', cwd: '/', isGod: true }, 'jim-1': { id: 'jim-1', name: 'Jim', cwd: '/' } }
  }));
  const hive = new HiveManager(() => home);
  hive.removeAgentRecord('jim-1');
  const reg = JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8'));
  assert.deepEqual(Object.keys(reg.agents), ['michael']);
  assert.equal(reg.godId, 'michael');
  assert.ok(exists(path.join(root, 'agents', 'jim-1', 'memory.md')), 'the registry call never touches the folder');
});

test('wiring: IPC, preload bridge, store, and the three sites', () => {
  const main = read('src/main/index.ts');
  assert.match(main, /backupNow: \(reason\) => roster\.backupNow\(reason\)/);
  assert.match(main, /ipcMain\.handle\('hive:deletePreview', \(_evt, id: unknown\) => previewAgentDelete\(agentDeleteDeps, id\)\);/);
  assert.match(main, /const r = deleteAgentRecord\(agentDeleteDeps, id, deleteFolder === true\);/, 'the folder only goes on an explicit true');
  const preload = read('src/preload/index.ts');
  assert.ok(preload.includes("ipcRenderer.invoke('hive:deletePreview', id)"));
  assert.ok(preload.includes("ipcRenderer.invoke('hive:deleteAgent', id, deleteFolder)"));
  const store = read('src/renderer/src/store/store.ts');
  const impl = store.slice(store.indexOf('  deleteAgent: (id) =>'));
  assert.ok(impl.length > 0 && /s\.agents\.filter/.test(impl.slice(0, 600)) && /s\.archivedAgents\.filter/.test(impl.slice(0, 600)) && /s\.restorableAgents\.filter/.test(impl.slice(0, 600)),
    'deleteAgent leaves the floor, the archive and the restorable list');
  const modal = read('src/renderer/src/components/DeleteAgentModal.tsx');
  assert.match(modal, /const \[alsoFolder, setAlsoFolder\] = useState\(false\);/, 'the folder box is off by default');
  assert.match(modal, /deleteFolder: alsoFolder && !!folder/);
  {
    const src = read('src/renderer/src/components/AgentDetailPanel.tsx');
    assert.match(src, /\{!agent\.isGod && !agent\.isAssistant && \(\s*<PixelButton variant="ghost" size="sm" onClick=\{\(\) => setDeleting\(true\)\}/, 'AgentDetailPanel: the delete button is not offered for god/assistant');
    assert.match(src, /\{deleting && <DeleteAgentModal agent=\{agent\} onClose=\{\(\) => setDeleting\(false\)\} \/>\}/);
  }
  {
    // t-877: FullscreenTerminal consolidated the standalone "borrar" ghost button into the
    // same PixelMenu as "cerrar", for the one case that offers both (!isGod && !isAssistant).
    const src = read('src/renderer/src/components/FullscreenTerminal.tsx');
    assert.match(src, /\{skin === 'professional' && !agent\.isGod && !agent\.isAssistant && \(\s*<PixelMenu/, 'FullscreenTerminal: the consolidated menu is Pro-only (t-508 pins Office byte-identical) and not offered for god/assistant');
    assert.match(src, /\{ key: 'delete', label: t\('deleteAgent\.button'\), title: t\('deleteAgent\.buttonTip', \{ name: agent\.name \}\), onSelect: \(\) => setDeleting\(true\) \}/, 'FullscreenTerminal: the delete item still calls setDeleting(true)');
    assert.match(src, /\{deleting && <DeleteAgentModal agent=\{agent\} onClose=\{\(\) => setDeleting\(false\)\} \/>\}/);
    // t-877/Angela review: PixelMenu itself only pins that it RESPECTS the caller's
    // array order, not what that order is -- pin the caller's array literally so
    // "cerrar" (close) stays first per the confirmed design (M1), not just "delete exists".
    assert.match(
      src,
      /items=\{\[\s*\{ key: 'close', label: t\('fullscreenTerminal\.closeButton'\), onSelect: onKill \},\s*\{ key: 'delete', label: t\('deleteAgent\.button'\), title: t\('deleteAgent\.buttonTip', \{ name: agent\.name \}\), onSelect: \(\) => setDeleting\(true\) \}\s*\]\}/,
      'FullscreenTerminal: PixelMenu items are ordered close-then-delete'
    );
    // t-877/Kelly gate P3: before this card every non-god agent got one plain X.
    // The professional-skin assistant branch is now its OWN standalone condition
    // (no PixelMenu, since an assistant only ever offers "cerrar") -- nothing pinned
    // that this branch still calls onKill, so `agent.isAssistant` could be flipped
    // to always-false and every OTHER test would stay green while the assistant
    // silently lost its only way to close in the professional skin.
    assert.match(
      src,
      /\{skin === 'professional' && !agent\.isGod && agent\.isAssistant && \(\s*<PixelButton variant="destructive" size="sm" onClick=\{onKill\}>/,
      'FullscreenTerminal: the professional-skin assistant branch still renders a plain close X wired to onKill'
    );
  }
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /\{!a\.isGod && !a\.isAssistant && \(\s*<PixelButton variant="ghost" size="sm" onClick=\{\(\) => setDeleting\(a\)\}/);
  assert.match(cc, /\{deleting && <DeleteAgentModal agent=\{deleting\} onClose=\{\(\) => setDeleting\(null\)\} \/>\}/);
  assert.ok(cc.includes('onClick={() => removeArchivedAgent(a.id)}'), 'the Archived list keeps its forget X (remove nothing)');
});

test('i18n: the deleteAgent section exists in all 4 locales, es-AR in Spanish', () => {
  const en = locale('en').deleteAgent;
  const keys = Object.keys(en);
  assert.ok(keys.length >= 10);
  for (const code of ['es-AR', 'ar', 'zh-CN']) {
    const s = locale(code).deleteAgent;
    for (const k of keys) {
      assert.equal(typeof s?.[k], 'string', `${code} deleteAgent.${k} is missing`);
      assert.deepEqual((s[k].match(/\{\{\w+\}\}/g) ?? []).sort(), (en[k].match(/\{\{\w+\}\}/g) ?? []).sort(), `${code} deleteAgent.${k} changes the interpolations`);
    }
  }
  const es = locale('es-AR').deleteAgent;
  assert.deepEqual(keys.filter((k) => es[k] === en[k]), [], 'es-AR deleteAgent strings still in English');
  assert.ok(!Object.values(es).some((v) => /eliminar/i.test(v)), 'es-AR deletes with "borrar", one action, one word');
  const used = read('src/renderer/src/components/DeleteAgentModal.tsx') + read('src/renderer/src/components/AgentDetailPanel.tsx');
  assert.deepEqual(keys.filter((k) => !used.includes(`'deleteAgent.${k}'`)), [], 'every deleteAgent key is used');
});
