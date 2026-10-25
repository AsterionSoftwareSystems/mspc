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
const base = (o = {}) => ({ agentId: 'pam', now: NOW, halted: false, haltedAt: null, haltEnforced: false, lastOutputAt: NOW - 1000, cwdExists: true,
  closingActive: false, steers: [], inboxSubjects: [], marker: null, ...o });
const CT = loadTs('src/main/closingTime.ts');
/** The REAL order texts closingTime.ts emits (the worker steer names CLOSING-TIME-ACK inside). */
const WORKER_STEER = CT.CLOSING_STEER_WORKER;
const BRIEF = CT.CLOSING_BRIEF_SUBJECT;

test('a healthy agent is not flagged', () => {
  assert.deepEqual(S.stuckSignals(base()), []);
});

test('haltedSilent: halted AND silent for over a minute; either half alone is not stuck', () => {
  const H = { halted: true, haltedAt: NOW - S.STUCK_SILENT_MS - 1 };
  assert.deepEqual(S.stuckSignals(base({ ...H, lastOutputAt: NOW - S.STUCK_SILENT_MS - 1 })), ['haltedSilent'], 'a halt no hook enforced, over a minute old, silent');
  assert.deepEqual(S.stuckSignals(base({ ...H, lastOutputAt: 0 })), ['haltedSilent'], 'never printed anything');
  assert.deepEqual(S.stuckSignals(base({ ...H, haltEnforced: true, lastOutputAt: 0 })), [], 'Kelly: an ENFORCED halt is an agent stopped as asked, not stuck');
  assert.deepEqual(S.stuckSignals(base({ ...H, lastOutputAt: NOW - 5000 })), [], 'halted, not yet enforced, but printing (a long tool call)');
  assert.deepEqual(S.stuckSignals(base({ halted: true, haltedAt: NOW - 5000, lastOutputAt: 0 })), [], 'halted only seconds ago');
  assert.deepEqual(S.stuckSignals(base({ lastOutputAt: NOW - 10 * S.STUCK_SILENT_MS })), [], 'silent but not halted: just idle');
  assert.deepEqual(S.stuckSignals(base({ ...H, lastOutputAt: null })), [], 'no PTY: not running');
});

test('Kelly\'s demo on a REAL ControlRegistry: a halt a hook enforced stays quiet and is NOT stuck; resume clears it', () => {
  const { ControlRegistry } = loadTs('src/main/control.ts');
  const c = new ControlRegistry();
  c.halt('pam');
  const first = c.haltInfo('pam');
  assert.equal(first.enforced, false);
  assert.ok(first.haltedAt > 0);
  const late = first.haltedAt + S.STUCK_SILENT_MS + 1;
  const facts = () => { const h = c.haltInfo('pam'); return base({ now: late, halted: c.shouldHalt('pam'), haltedAt: h.haltedAt, haltEnforced: h.enforced, lastOutputAt: 0 }); };
  assert.deepEqual(S.stuckSignals(facts()), ['haltedSilent'], 'asked, never enforced, silent: a wedge');
  c.markHaltEnforced('pam'); // what the hook does when it stops the agent for the halt
  assert.deepEqual(S.stuckSignals(facts()), [], 'enforced: stopped as asked');
  c.halt('pam'); // pressed again while already halted and stopped
  assert.deepEqual(c.haltInfo('pam'), { haltedAt: first.haltedAt, enforced: true }, 'a repeated halt does not un-enforce an agent already stopped');
  c.resume('pam');
  assert.deepEqual(c.haltInfo('pam'), { haltedAt: null, enforced: false });
  c.halt('pam');
  assert.equal(c.haltInfo('pam').enforced, false, 'a NEW halt has to be enforced again');
});

test('the hook that enforces a halt marks it', () => {
  assert.match(code('src/main/hooks.ts'), /if \(agentId && this\.control\?\.shouldHalt\(agentId\)\) \{\s*this\.emit\(agentId, event, p\);\s*this\.control\?\.markHaltEnforced\(agentId\);/);
});

test('the folder probed is the REGISTERED one: a renderer path can never reach existsSync (spy)', () => {
  const probed = [];
  const deps = {
    now: () => NOW, registeredCwd: (id) => ({ pam: '~/work/pam' })[id], expand: (p) => p.replace(/^~/, '/home/u'),
    exists: (p) => { probed.push(p); return false; },
    halted: () => false, haltInfo: () => ({ haltedAt: null, enforced: false }), lastOutputAt: () => NOW,
    closingActive: () => false, steers: () => [], inboxSubjects: () => [], marker: () => null,
    terminalBlocked: () => null, // t-653: this agent's screen is taking input
    unsubmittedSince: () => 0 // t-2077: no hold
  };
  assert.deepEqual(S.stuckSignals(S.stuckFactsFor('pam', deps)), ['cwdMissing']);
  assert.deepEqual(probed, ['/home/u/work/pam'], 'only the registered folder, tilde-expanded');
  probed.length = 0;
  assert.equal(S.stuckFactsFor('ghost', deps).cwdExists, null, 'no registered folder: nothing is probed');
  assert.deepEqual(probed, []);
  assert.equal(S.stuckFactsFor.length, 2, 'stuckFactsFor(agentId, deps): there is no path argument');
  assert.doesNotMatch(code(C('StuckBanner')), /agentStuckSignals\([^)]*cwd/, 'the banner sends no folder');
});

test('cwdMissing: only when the folder was checked and is gone', () => {
  assert.deepEqual(S.stuckSignals(base({ cwdExists: false })), ['cwdMissing']);
  assert.deepEqual(S.stuckSignals(base({ cwdExists: null })), [], 'no folder recorded');
});

test('an old closing-time ORDER still pending (steer or inbox) is flagged; the cure and the replies are not', () => {
  assert.deepEqual(S.stuckSignals(base({ steers: ['keep going', WORKER_STEER] })), ['closingSteer']);
  assert.deepEqual(S.stuckSignals(base({ inboxSubjects: [BRIEF] })), ['closingInbox']);
  assert.deepEqual(S.stuckSignals(base({ steers: [CT.CLOSING_STEER_GOD] })), ['closingSteer'], 'god\'s steer too');
  // Chatter ABOUT the feature is not an order (fb502f8 review): only the exact order texts are.
  for (const s of ['Closing time fix: review dfd76aa before stage 5', 'closing-time.json marker nit', 'Closing time review OK', 'Closing time, anyone?', 'CLOSING TIME CANCELLED', 'CLOSING TIME IS OVER — new shift', 'CLOSING-TIME-ACK', 'closing time ack', 'CLOSING-TIME-COMPLETE', 'Re: t-524 status']) {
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
  // t-624b: the facts moved into agentStuckSignals(), shared with god's UNSTICK precondition; the
  // handler is a one-line guard over it, so the slice starts at the function.
  const i = idx.indexOf('function agentStuckSignals(agentId: string): string[] {');
  assert.ok(i >= 0, 'the fact gatherer exists');
  const body = idx.slice(i, idx.indexOf("ipcMain.handle('pty:list'", i));
  assert.match(body, /ipcMain\.handle\('agent:stuckSignals', \(_evt, agentId: unknown\) => \(typeof agentId === 'string' \? agentStuckSignals\(agentId\) : \[\]\)\);/, 'the renderer sends ONLY the id');
  for (const s of ['stuckFactsFor(agentId', 'registeredCwd: (id) => hive.registry().agents[id]?.cwd', 'expand: expandTilde', 'exists: existsSync',
    'ptyForAgent(id)', 'control.snapshot(id).halted', 'control.haltInfo(id)', 'control.peekSteers(id)', 'closingTime.isActive()',
    'hive.inbox(id)', 'closingTime.readMarker()']) assert.ok(body.includes(s), s);
  assert.doesNotMatch(body, /takeSteer|clearSteers|writeFileSync|renameSync|rmSync/, 'it only reads');
  assert.match(code('src/preload/index.ts'), /agentStuckSignals: \(agentId: string\): Promise<string\[\]> =>\s*ipcRenderer\.invoke\('agent:stuckSignals', agentId\)/);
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

test('the 10 stuckBanner strings exist in all four locales, one for every signal; es-AR is translated, ar and zh-CN carry English', () => {
  const L = (c) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).stuckBanner;
  const en = L('en'), es = L('es-AR'), ar = L('ar'), zh = L('zh-CN');
  const KEYS = ['label', 'more', 'tip', 'haltedSilent', 'cwdMissing', 'closingSteer', 'closingInbox', 'closingNoNewShift', 'terminalBlocked', 'deliveryHeld'];
  assert.deepEqual(Object.keys(en).sort(), [...KEYS].sort());
  for (const k of KEYS) {
    assert.ok(es[k] && es[k] !== en[k], `es-AR ${k}`);
    assert.equal(ar[k], en[k], `ar ${k}`);
    assert.equal(zh[k], en[k], `zh-CN ${k}`);
  }
  const signals = code('src/main/stuckAgent.ts').match(/export type StuckSignal = ([^;]+);/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1));
  for (const k of signals) assert.ok(en[k], `a string for ${k}`);
});
