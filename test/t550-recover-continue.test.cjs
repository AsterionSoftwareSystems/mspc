'use strict';

/**
 * t-550 (god, Nicolás's screenshot): with a corrupted Claude config, the agent came back
 * only through the monitor's "restart & continue", not through any of Recover's three
 * options. The trace (read-only) found that neither path types an answer into the engine's
 * prompt or uses another CLI flag; the differences are the monitor button's contract:
 * the session is checked BEFORE anything is stopped, the replacement terminal listens
 * BEFORE the spawn (so a startup prompt is on screen), the command is rebuilt from the
 * current settings, and the conversation must resume (explicit session + requireResume).
 * Recover now offers that as a 4th option; the other three and the engine-row button stay.
 *
 * NOT PROVEN: a real engine showing a real prompt in a real window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const F = loadTs('src/renderer/src/components/recoverAgentFlow.ts');
const JIM = { id: 'jim', name: 'Jim', ptyId: 'pty-jim', cwd: '/w/jim' };

function deps(over = {}) {
  const calls = [];
  const d = {
    forceStop: async (p) => { calls.push(['stop', p]); return { ok: true }; },
    disposeTerminal: (p) => calls.push(['dispose', p]),
    folderExists: async () => true,
    setCwd: () => {},
    clearQueue: () => {},
    respawn: async (o) => { calls.push(['respawn', o]); return { ok: true, resumed: true }; },
    canContinue: async () => { calls.push(['check']); return null; },
    ...over
  };
  return { d, calls };
}

test('continue: no session to continue → nothing is stopped and the reason is given', async () => {
  const { d, calls } = deps({ canContinue: async () => 'Nothing was stopped: Jim has no recorded session to continue.' });
  const r = await F.recoverAgentFlow(JIM, 'continue', {}, d);
  assert.deepEqual(r, { ok: false, stage: 'continue', error: 'Nothing was stopped: Jim has no recorded session to continue.' });
  assert.deepEqual(calls, [], 'no stop, no respawn');
});

test('continue: the session is checked BEFORE the stop, then the respawn asks to continue it', async () => {
  const { d, calls } = deps();
  const r = await F.recoverAgentFlow(JIM, 'continue', {}, d);
  assert.deepEqual(r, { ok: true, resumed: true, cwd: '/w/jim' });
  assert.deepEqual(calls.map((c) => c[0]), ['check', 'stop', 'dispose', 'respawn']);
  assert.deepEqual(calls[3][1], { cwd: '/w/jim', resume: true, continue: true });
});

test('without a session check, continuing is refused before anything is stopped', async () => {
  const { d, calls } = deps({ canContinue: undefined });
  const r = await F.recoverAgentFlow(JIM, 'continue', {}, d);
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'continue');
  assert.deepEqual(calls, []);
});

test('the three existing options are unchanged: no session check, and they never ask to continue', async () => {
  for (const [action, resume] of [['restart', true], ['clean', false]]) {
    const { d, calls } = deps();
    await F.recoverAgentFlow(JIM, action, {}, d);
    assert.ok(!calls.some((c) => c[0] === 'check'), `${action}: no session check`);
    assert.deepEqual(calls.find((c) => c[0] === 'respawn')[1], { cwd: '/w/jim', resume, continue: false }, action);
  }
  const { d, calls } = deps();
  await F.recoverAgentFlow(JIM, 'folder', { newCwd: '/w/new' }, d);
  assert.deepEqual(calls.find((c) => c[0] === 'respawn')[1], { cwd: '/w/new', resume: true, continue: false });
});

test('the modal: a 4th option with the monitor button\'s contract (pins)', () => {
  const rm = code('src/renderer/src/components/RecoverAgentModal.tsx');
  for (const k of ['restart', 'folder', 'clean', 'continue']) assert.ok(rm.includes(`option('${k}', t('recoverAgent.${k}Label')`), `option ${k}`);
  // the session is checked through the registry (and the transcript for Claude)
  assert.match(rm, /canContinue: async \(\) => \{[\s\S]*?sessionId = registry\.agents\[agent\.id\]\?\.sessionId;[\s\S]*?window\.cth\.resolveSessionCwd\(sessionId\)/);
  const at = rm.indexOf('respawn: async ({ cwd, resume, continue: cont })');
  assert.ok(at > 0);
  const rs = rm.slice(at, rm.indexOf('return { ok: res.ok', at));
  assert.match(rs, /const command = cont && cfg\s*\? buildSpawnCommand\(cfg, agent\.model, provider\)/, 'the current settings');
  const acq = rs.indexOf('if (cont) acquireTerminal(ptyId);');
  assert.ok(acq > 0 && acq < rs.indexOf('window.cth.spawnPty({'), 'the terminal listens BEFORE the spawn');
  assert.match(rs, /\.\.\.\(cont \? \{ resumeSessionId: sessionId, requireResume: true \} : \{\}\)/);
  assert.match(rs, /if \(cont && res\.ok && res\.resumed !== true\) return \{ ok: false, error: t\('recoverAgent\.continueRefused'\) \};/);
  assert.match(rs, /cols: cont \? size\.cols : 100, rows: cont \? size\.rows : 30/, 'the live size');
});

test('the engine-row button stays, and Recover\'s look is untouched (Chill included)', () => {
  const cc = code('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.ok(cc.includes('restartWithModel(a, a.model, { resume: true })'), 'the monitor\'s restart & continue is still there');
  const rm = code('src/renderer/src/components/RecoverAgentModal.tsx');
  assert.ok(rm.includes("const option = (value: RecoverAction, label: string, effect: string, extra?: React.ReactNode) => ("), 'same option row');
  assert.ok(rm.includes("background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)'"), 'same veils');
});

test('i18n: the option exists in English and is translated in Spanish', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/en.json'), 'utf8')).recoverAgent;
  const es = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/es-AR.json'), 'utf8')).recoverAgent;
  for (const k of ['continueLabel', 'continueEffect', 'continueNoSession', 'continueNoTranscript', 'continueRefused']) {
    assert.equal(typeof en[k], 'string', k);
    assert.notEqual(es[k], en[k], `${k} is translated`);
  }
  assert.equal(es.continueLabel, 'Reiniciar y seguir', 'the same words as the monitor button');
});
