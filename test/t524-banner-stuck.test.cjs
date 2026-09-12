'use strict';

/**
 * t-524 banner: an agent's header says when it looks stuck, by MEASURABLE signs only
 * (stage 0 report, row 3 and the closing-time addendum §3), and a click opens the
 * Recover modal. Main computes the signs in one pure function (stuckAgent.ts):
 *   - haltedSilent: halted AND silent for over a minute (the stop never finished);
 *   - cwdMissing: its folder is gone (this also covers a spawn that failed with
 *     `cwd does not exist`: the folder is checked live);
 *   - closingSteer / closingInbox: an old closing-time ORDER still pending while no
 *     closing time is active;
 *   - closingNoNewShift: a recipient of an ended closing time with no new-shift note.
 *
 * NOT PROVEN: the banner on screen; a real halted agent over a real minute.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const C = (n) => `src/renderer/src/components/${n}.tsx`;
const S = loadTs('src/main/stuckAgent.ts');
const NOW = 1_800_000_000_000;
const base = (o = {}) => ({ agentId: 'pam', now: NOW, halted: false, lastOutputAt: NOW - 1000, cwdExists: true,
  closingActive: false, steers: [], inboxSubjects: [], marker: null, ...o });
/** The shape of the real worker steer: it names CLOSING-TIME-ACK further on. */
const WORKER_STEER = 'CLOSING TIME — the office is shutting down. Finish your current step but do NOT start new work. Reply to god with an inbox message whose subject is exactly "CLOSING-TIME-ACK".';
const BRIEF = 'CLOSING TIME — run the shutdown protocol now';

test('a healthy agent is not flagged', () => {
  assert.deepEqual(S.stuckSignals(base()), []);
});

test('haltedSilent: halted AND silent for over a minute; either half alone is not stuck', () => {
  assert.deepEqual(S.stuckSignals(base({ halted: true, lastOutputAt: NOW - S.STUCK_SILENT_MS - 1 })), ['haltedSilent']);
  assert.deepEqual(S.stuckSignals(base({ halted: true, lastOutputAt: 0 })), ['haltedSilent'], 'never printed anything');
  assert.deepEqual(S.stuckSignals(base({ halted: true, lastOutputAt: NOW - 5000 })), [], 'halted but still printing');
  assert.deepEqual(S.stuckSignals(base({ lastOutputAt: NOW - 10 * S.STUCK_SILENT_MS })), [], 'silent but not halted: just idle');
  assert.deepEqual(S.stuckSignals(base({ halted: true, lastOutputAt: null })), [], 'no PTY: not running');
});

test('cwdMissing: only when the folder was checked and is gone', () => {
  assert.deepEqual(S.stuckSignals(base({ cwdExists: false })), ['cwdMissing']);
  assert.deepEqual(S.stuckSignals(base({ cwdExists: null })), [], 'no folder recorded');
});

test('an old closing-time ORDER still pending (steer or inbox) is flagged; the cure and the replies are not', () => {
  assert.deepEqual(S.stuckSignals(base({ steers: ['keep going', WORKER_STEER] })), ['closingSteer']);
  assert.deepEqual(S.stuckSignals(base({ inboxSubjects: [BRIEF] })), ['closingInbox']);
  for (const s of ['CLOSING TIME CANCELLED', 'CLOSING TIME IS OVER — new shift', 'CLOSING-TIME-ACK', 'closing time ack', 'CLOSING-TIME-COMPLETE', 'Re: t-524 status']) {
    assert.deepEqual(S.stuckSignals(base({ inboxSubjects: [s], steers: [s] })), [], s);
  }
});

test('closingNoNewShift: a recipient of an ended, not cancelled, closing time that has had no new-shift note', () => {
  const m = { startedAt: 'x', recipients: ['god', 'pam'], state: 'ended', reason: 'complete' };
  assert.deepEqual(S.stuckSignals(base({ marker: m })), ['closingNoNewShift']);
  assert.deepEqual(S.stuckSignals(base({ marker: { ...m, notifiedAt: 'y' } })), [], 'the note went out');
  assert.deepEqual(S.stuckSignals(base({ marker: { ...m, reason: 'cancelled', notified: ['god', 'pam'] } })), [], 'cancel told everyone');
  assert.deepEqual(S.stuckSignals(base({ marker: { ...m, notified: ['pam'] } })), [], 'already told, even while another recipient is pending');
  assert.deepEqual(S.stuckSignals(base({ marker: { ...m, reason: 'cancelled', notified: ['god'] } })), ['closingNoNewShift'], 'a cancel that failed to reach it');
  assert.deepEqual(S.stuckSignals(base({ marker: { ...m, recipients: ['god'] } })), [], 'not a recipient');
});

test('while a closing time IS active none of its signals fire; the same facts afterwards fire all three', () => {
  const facts = { steers: [WORKER_STEER], inboxSubjects: [BRIEF], marker: { startedAt: 'x', recipients: ['pam'], state: 'active' } };
  assert.deepEqual(S.stuckSignals(base({ ...facts, closingActive: true })), []);
  assert.deepEqual(S.stuckSignals(base(facts)), ['closingSteer', 'closingInbox', 'closingNoNewShift']);
});

test('ControlRegistry.peekSteers reads the queue WITHOUT delivering it', () => {
  const { ControlRegistry } = loadTs('src/main/control.ts');
  const c = new ControlRegistry();
  c.steer('pam', 'first');
  c.steer('pam', 'second');
  c.peekSteers('pam').push('mutated');
  assert.deepEqual(c.peekSteers('pam'), ['first', 'second']);
  assert.equal(c.takeSteer('pam'), 'first', 'delivery order untouched');
  assert.deepEqual(c.peekSteers('nobody'), []);
});

test('main gathers the facts in ONE read-only IPC; preload exposes it', () => {
  const idx = code('src/main/index.ts');
  const i = idx.indexOf("ipcMain.handle('agent:stuckSignals'");
  assert.ok(i >= 0, 'the handler exists');
  const body = idx.slice(i, idx.indexOf("ipcMain.handle('pty:list'", i));
  for (const s of ['ptyForAgent(agentId)', 'control.snapshot(agentId).halted', 'control.peekSteers(agentId)', 'closingTime.isActive()',
    'hive.inbox(agentId)', 'closingTime.readMarker()', 'existsSync(cwd)']) assert.ok(body.includes(s), s);
  assert.doesNotMatch(body, /takeSteer|clearSteers|writeFileSync|renameSync|rmSync/, 'it only reads');
  assert.match(code('src/preload/index.ts'), /agentStuckSignals: \(agentId: string, cwd: string\): Promise<string\[\]> =>\s*ipcRenderer\.invoke\('agent:stuckSignals', agentId, cwd\)/);
});

test('StuckBanner polls while visible, renders nothing when not stuck, and opens Recover; it sits in both agent headers AND god\'s Command Center header', () => {
  const s = code(C('StuckBanner'));
  assert.match(s, /setInterval\(whenVisible\(load\), STUCK_POLL_MS\)/);
  assert.match(s, /if \(!signals\.length\) return null;/);
  assert.match(s, /onClick=\{onRecover\}/);
  for (const f of ['AgentDetailPanel', 'FullscreenTerminal', 'CommandCenterPanel']) {
    assert.match(code(C(f)), /<StuckBanner agent=\{agent\} onRecover=\{\(\) => setRecovering\(true\)\} \/>/, f);
  }
});

test('the 8 stuckBanner strings exist in all four locales, one for every signal; es-AR is translated, ar and zh-CN carry English', () => {
  const L = (c) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).stuckBanner;
  const en = L('en'), es = L('es-AR'), ar = L('ar'), zh = L('zh-CN');
  const KEYS = ['label', 'more', 'tip', 'haltedSilent', 'cwdMissing', 'closingSteer', 'closingInbox', 'closingNoNewShift'];
  assert.deepEqual(Object.keys(en).sort(), [...KEYS].sort());
  for (const k of KEYS) {
    assert.ok(es[k] && es[k] !== en[k], `es-AR ${k}`);
    assert.equal(ar[k], en[k], `ar ${k}`);
    assert.equal(zh[k], en[k], `zh-CN ${k}`);
  }
  const signals = code('src/main/stuckAgent.ts').match(/export type StuckSignal = ([^;]+);/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1));
  for (const k of signals) assert.ok(en[k], `a string for ${k}`);
});
