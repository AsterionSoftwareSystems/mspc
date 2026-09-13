'use strict';

/**
 * t-524 stage 2: the Recover button and modal are wired the way the flow needs.
 * The flow itself (components/recoverAgentFlow.ts) is driven in
 * t524-stage2-recover-flow.test.cjs; this file pins the wiring around it in
 * source, and the strings in all four locales.
 *
 * NOT PROVEN: the modal rendered on screen; a real respawn through Electron.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const C = (n) => `src/renderer/src/components/${n}.tsx`;
const KEYS = ['title', 'intro', 'godNote', 'restartLabel', 'restartEffect', 'folderLabel', 'folderEffect', 'folderMissing', 'folderPick',
  'folderChosen', 'cleanLabel', 'cleanEffect', 'clearQueueLabel', 'confirm', 'working', 'cancel', 'folderFailed', 'killFailed',
  'spawnFailed', 'button', 'buttonTip',
  // t-550: "restart and continue"
  'continueLabel', 'continueEffect', 'continueNoSession', 'continueNoTranscript', 'continueRefused'];

test('both agent headers (Chill panel, focus header) offer "recover…" for EVERY agent, god included, and open the modal', () => {
  for (const f of ['AgentDetailPanel', 'FullscreenTerminal']) {
    const s = code(C(f));
    assert.match(s, /import \{ RecoverAgentModal \} from '\.\/RecoverAgentModal';/, f);
    assert.match(s, /const \[recovering, setRecovering\] = useState\(false\);/, f);
    const i = s.indexOf('onClick={() => setRecovering(true)}');
    assert.ok(i >= 0, `${f}: the button`);
    const before = s.slice(Math.max(0, s.lastIndexOf('\n', s.lastIndexOf('<PixelButton', i)) - 200), i);
    assert.doesNotMatch(before.split('\n').slice(-2).join('\n'), /isGod/, `${f}: not gated on isGod`);
    assert.match(s, /title=\{t\('recoverAgent\.buttonTip', \{ name: agent\.name \}\)\}/, f);
    assert.match(s, /\{recovering && <RecoverAgentModal agent=\{agent\} onClose=\{\(\) => setRecovering\(false\)\} \/>\}/, f);
  }
});

test('the modal stops the tree with agentForceStop (never killPty), checks folders with main, and respawns with the saved settings', () => {
  const s = code(C('RecoverAgentModal'));
  assert.match(s, /forceStop: \(ptyId\) => window\.cth\.agentForceStop\(ptyId\),/);
  assert.doesNotMatch(s, /killPty\(/);
  assert.match(s, /folderExists: async \(p\) => \(await window\.cth\.floorCwdCheck\(\[p\]\)/);
  assert.match(s, /setCwd: \(id, cwd\) => updateAgent\(id, \{ cwd \}\),/, 'the new folder is saved to the roster');
  assert.match(s, /: \(agent\.command \?\? ''\)\.trim\(\) \|\| \(cfg \? buildSpawnCommand\(cfg, agent\.model, provider\) : ''\);/, 't-550: the three options respawn with the SAVED command; restart and continue rebuilds it from the current settings');
  assert.match(s, /hive: \{ id: agent\.id, name: agent\.name, provider, cwd, role: roleForHiveSpawn\(agent\)(, \.\.\.\(cont \? \{ isGod: agent\.isGod, isAssistant: agent\.isAssistant \} : \{\}\))? \}/, 'the registry entry follows the new folder (t-550: continue adds isGod/isAssistant, as the monitor does)');
  assert.match(s, /recoverAgentFlow\(agent, action, \{ newCwd, clearQueue: dropQueue \}/);
});

test('a missing folder preselects "change folder"; the queue checkbox starts OFF; "change folder" needs a chosen folder; god gets its note', () => {
  const s = code(C('RecoverAgentModal'));
  assert.match(s, /if \(alive && r\[agent\.cwd as string\] === false\) \{ setCwdMissing\(true\); setAction\('folder'\); \}/);
  assert.match(s, /const \[dropQueue, setDropQueue\] = useState\(false\);/);
  assert.match(s, /disabled=\{busy \|\| \(action === 'folder' && !newCwd\)\}/);
  assert.match(s, /\{agent\.isGod && <div[^>]*>\{t\('recoverAgent\.godNote'/);
});

test('the 26 recoverAgent strings exist in all four locales; es-AR is translated, ar and zh-CN carry English', () => {
  const L = (c) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).recoverAgent;
  const en = L('en'), es = L('es-AR'), ar = L('ar'), zh = L('zh-CN');
  assert.deepEqual(Object.keys(en).sort(), [...KEYS].sort());
  for (const [name, loc] of [['es-AR', es], ['ar', ar], ['zh-CN', zh]]) assert.deepEqual(Object.keys(loc).sort(), [...KEYS].sort(), name);
  for (const k of KEYS) assert.notEqual(es[k], en[k], `es-AR recoverAgent.${k} is translated`);
  assert.deepEqual(ar, en);
  assert.deepEqual(zh, en);
  assert.match(en.cleanEffect, /FRESH session/);
  assert.match(en.folderEffect, /if not, it starts a fresh one/, 'says only what is true: resume is tried, fresh is the fallback');
});
