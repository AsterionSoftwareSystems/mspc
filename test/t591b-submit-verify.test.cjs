'use strict';

/**
 * t-591b: AN AUTOMATED MESSAGE ENDS UP SUBMITTED, OR IS KNOWN NOT TO BE.
 *
 * Both automated writers typed the text, slept 140 ms and wrote "\r", and the
 * delivery counted as done once both writes returned. When the TUI read the text and
 * its Enter as one chunk, the Enter became a newline INSIDE the input box: the inbox
 * notice sat there unsent, the queue acknowledged it, and the next nudge was typed
 * on top of it (research/munder-difflin/t591-inject-submit-dwight.md; god's prompt,
 * 2026-09-13 21:11Z).
 *
 * The fake TUI below reproduces exactly that: an Enter can be ABSORBED (it becomes a
 * newline in the box), and only a submitting Enter fires the UserPromptSubmit hook,
 * some time later. Pinned: a merged Enter is retried with the Enter alone and the
 * message is submitted; a persistent failure is reported, not acknowledged, and
 * nothing is typed on top of it; the happy path is unchanged; the watchdog and the
 * renderer are wired to all of it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SV = loadTs('src/shared/submitVerify.ts');
const { deliverVerified, isLateSubmitted } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
const TA = loadTs('src/renderer/src/components/terminalAutomation.ts');
// t-591b: the automation-draft lifecycle, pure so it loads without xterm (which is
// why terminalPool.ts delegates the field transitions to it — see below).
const AD = loadTs('src/renderer/src/components/automationDraft.ts');
const { WorkerWakeWatchdog } = loadTs('src/main/workerWake.ts');

const NUDGE = 'You have new hive inbox message(s): read your inbox now.';

/** A fake Claude TUI on a fake clock. `absorb`: how many Enters land as a newline in
 *  the input box instead of submitting. A submitting Enter clears the box and fires
 *  the UserPromptSubmit hook `hookDelayMs` later. */
function fakeTui({ absorb = 0, hookDelayMs = 200, dead = false } = {}) {
  const t = { now: 0, writes: [], enterAt: [], box: '', sent: [], hookAt: null };
  let left = absorb;
  t.io = {
    write(data) {
      if (dead) return { ok: false, error: 'no pty: pty-x' };
      t.writes.push(data);
      if (data !== '\r') { t.box += data; return { ok: true }; }
      t.enterAt.push(t.now);
      if (!t.box) return { ok: true };                       // Enter on an empty prompt: nothing
      if (left > 0) { left--; t.box += '\n'; return { ok: true }; } // the merged-chunk failure
      t.sent.push(t.box);
      t.box = '';
      t.hookAt = t.now + hookDelayMs;
      return { ok: true };
    },
    sleep(ms) { t.now += ms; return Promise.resolve(); },
    submitted() { return t.hookAt !== null && t.now >= t.hookAt; }
  };
  return t;
}

// ---------------------------------------------------------------- typeAndSubmit

test('happy path: text, then ONE Enter, submitted, exactly as before', async () => {
  const t = fakeTui();
  const r = await SV.typeAndSubmit(t.io, NUDGE);
  assert.deepEqual(r, { outcome: 'submitted', enters: 1 });
  assert.deepEqual(t.writes, [NUDGE, '\r']);
  assert.deepEqual(t.sent, [NUDGE]);
  assert.equal(t.enterAt[0], SV.ENTER_GAP_MS, 'the Enter still comes 140 ms after the text');
});

test('the Enter merged with the text (absorbed as a newline) -> the Enter ALONE is retried -> submitted', async () => {
  const t = fakeTui({ absorb: 1 });
  const r = await SV.typeAndSubmit(t.io, NUDGE);
  assert.deepEqual(r, { outcome: 'submitted', enters: 2 });
  assert.deepEqual(t.writes, [NUDGE, '\r', '\r'], 'the text is written ONCE; only the Enter is re-sent');
  assert.equal(t.sent.length, 1);
  assert.equal(t.box, '', 'nothing is left on the prompt');
});

test('two absorbed Enters: the second retry submits it', async () => {
  const t = fakeTui({ absorb: 2 });
  const r = await SV.typeAndSubmit(t.io, NUDGE);
  assert.deepEqual(r, { outcome: 'submitted', enters: 3 });
  assert.deepEqual(t.writes, [NUDGE, '\r', '\r', '\r']);
});

test('persistent failure: reported unsubmitted after 1 + 2 Enters, the text never retyped', async () => {
  const t = fakeTui({ absorb: 99 });
  const r = await SV.typeAndSubmit(t.io, NUDGE);
  assert.deepEqual(r, { outcome: 'unsubmitted', enters: 1 + SV.ENTER_RETRIES });
  assert.equal(t.writes.filter((w) => w === NUDGE).length, 1, 'no stacking: the text is typed once');
  assert.deepEqual(t.writes.slice(1), ['\r', '\r', '\r']);
  assert.deepEqual(t.sent, []);
});

test('timing: the first Enter gets the ~1.5 s verify window, each retry comes 300-500 ms after the last', async () => {
  const t = fakeTui({ absorb: 99 });
  await SV.typeAndSubmit(t.io, NUDGE);
  const [first, second, third] = t.enterAt;
  assert.equal(second - first, SV.SUBMIT_VERIFY_MS);
  assert.ok(third - second >= 300 && third - second <= 500, `retry gap ${third - second} ms`);
  assert.ok(SV.ENTER_RETRY_GAP_MS >= 300 && SV.ENTER_RETRY_GAP_MS <= 500);
  assert.ok(SV.ENTER_RETRIES >= 1 && SV.ENTER_RETRIES <= 2);
});

test('a slow hook inside the window is not a failure: no extra Enter', async () => {
  const t = fakeTui({ hookDelayMs: 1400 });
  const r = await SV.typeAndSubmit(t.io, NUDGE);
  assert.deepEqual(r, { outcome: 'submitted', enters: 1 });
});

test('without an evidence source the old path runs unchanged and is reported unverified', async () => {
  const t = fakeTui({ absorb: 99 });
  const { submitted, ...io } = t.io;
  const r = await SV.typeAndSubmit(io, NUDGE);
  assert.deepEqual(r, { outcome: 'unverified', enters: 1 });
  assert.deepEqual(t.writes, [NUDGE, '\r']);
});

test('a dead pty still rejects (a failed write never looks delivered, #36)', async () => {
  await assert.rejects(SV.typeAndSubmit(fakeTui({ dead: true }).io, NUDGE), /no pty/);
});

test('scope: Claude only, never a slash command (a retried Enter would pick a menu item)', () => {
  assert.equal(SV.shouldVerifySubmit('claude', NUDGE), true);
  for (const p of ['kimi', 'codex', 'antigravity', 'gemini', undefined]) {
    assert.equal(SV.shouldVerifySubmit(p, NUDGE), false, String(p));
  }
  assert.equal(SV.shouldVerifySubmit('claude', '/model'), false);
  assert.equal(SV.shouldVerifySubmit('claude', '  /clear'), false);
  assert.equal(SV.shouldVerifySubmit('claude', '   '), false);
});

// ------------------------------------------------------------------- the queue ack

test('queue: an unsubmitted delivery is NOT acknowledged, and is not a write failure', async () => {
  let acked = 0;
  const ack = () => { acked++; };
  assert.equal(await deliverVerified(async () => ({ outcome: 'unsubmitted' }), ack), 'unsubmitted');
  assert.equal(acked, 0);
  assert.equal(await deliverVerified(async () => { throw new Error('no pty'); }, ack), 'failed');
  assert.equal(acked, 0);
  assert.equal(await deliverVerified(async () => ({ outcome: 'submitted' }), ack), 'delivered');
  // t-896: BEFORE this card 'unverified' folded into 'delivered' and acked here too — the
  // accumulation bug (research/munder-difflin/t896-enter-ryan.md). It is now held exactly
  // like 'unsubmitted' (see the t-896 section below for the full hold/release/coalesce
  // behaviour this enables).
  assert.equal(await deliverVerified(async () => ({ outcome: 'unverified' }), ack), 'unverified');
  assert.equal(acked, 1, 'submitted is still the only immediate ack among the four');
});

// ---------------------------------------------------------- no stacking (renderer)

const baseState = { exited: false, pickerOpen: false, inputDirty: false, settleUntil: 0 };

test('gate: an automation draft holds delivery like a draft, and never expires into typing on top', () => {
  const now = 1_000_000;
  assert.equal(TA.terminalAutomationBlock({ ...baseState }, now), null);
  const held = { ...baseState, automationDraft: true };
  assert.equal(TA.terminalAutomationBlock(held, now), 'draft');
  assert.equal(TA.canAutomateTerminal(held, now), false);
  assert.equal(TA.canAutomateTerminal(held, now + 10 * TA.STALE_INPUT_MS), false, 'no staleness expiry');
});

// ---------------------------------------------------------- no stacking (watchdog)

function fact(overrides = {}) {
  return {
    agentId: 'alice', ptyId: 'pty-alice', lastOutputAt: 100_000, inboxCount: 1,
    autoDeliveryPaused: false, paused: false, halted: false, ...overrides
  };
}

test('watchdog: a nudge left unsubmitted holds further nudges until a submit hook', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('alice', 0);
  assert.deepEqual(w.decide([fact()], 1_000_000), [], 'held');
  w.noteHook('alice', 'Status', undefined, 10);
  assert.deepEqual(w.decide([fact()], 1_000_000), [], 'a statusLine tick is not evidence');
  w.noteHook('alice', 'UserPromptSubmit', undefined, 20);
  assert.equal(w.lastPromptSubmit('alice'), 20);
  assert.deepEqual(w.decide([fact()], 1_000_000), ['alice'], 'released by the submit');
});

test('watchdog: forget() drops the hold with the rest of the per-agent state', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('alice', 0);
  w.forget('alice', 'pty-alice');
  assert.deepEqual(w.decide([fact()], 1_000_000), ['alice']);
});

// ----------------------------------------------------------------- log.jsonl events

test('log events: known kinds and bounded fields only, the path set by the receiver', () => {
  const ev = SV.sanitizeDeliveryLog({
    kind: 'deliver-unsubmitted', agentId: 'god', path: 'watchdog', outcome: 'unsubmitted', enters: 3,
    chars: 431, messageId: 'q-1', nudge: true, ids: ['m1', '../x', 7], text: 'SECRET', late: false
  }, 'renderer');
  assert.deepEqual(ev, {
    kind: 'deliver-unsubmitted', path: 'renderer', agentId: 'god', nudge: true, outcome: 'unsubmitted',
    enters: 3, chars: 431, messageId: 'q-1', ids: ['m1'], late: false
  });
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'spawn', agentId: 'god' }, 'renderer'), null);
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'nudge', agentId: 'a b' }, 'renderer'), null);
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'nudge', agentId: 'god', enters: 1e6 }, 'renderer').enters, undefined);
  assert.equal(SV.sanitizeDeliveryLog(null, 'renderer'), null);
});

// --------------------------------------------------------------------- the wiring

test('renderer drain: verified submit, no ack + automation draft on unsubmitted, late submit acknowledged', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /const verdict = await deliverVerified\(/);
  assert.match(hive, /submitToPty\([\s\S]{0,200}?target\.id\s*\)/, 'the drain names the agent whose hook is the evidence');
  assert.match(hive, /verdict === 'unsubmitted'\) \{\s*markAutomationDraft\(target\.ptyId, next\.id\);/);
  assert.match(hive, /kind: 'deliver-unsubmitted'/);
  // The late-ack branch guards on isLateSubmitted (behaviourally tested below), so
  // a `false &&` short-circuit can't sneak past a mere text match of the call.
  assert.match(hive, /if \(isLateSubmitted\(takeLateSubmitted\(target\.ptyId\), next\.id\)\) \{/);
  assert.doesNotMatch(hive, /deliverWithAcknowledgement\(/, 'the unverified ack is gone from the drain');
  assert.match(hive, /const result = await typeAndSubmit\(/, 'submitToPty goes through the shared module');
  assert.match(hive, /e\.event === 'UserPromptSubmit'\) lastPromptSubmitAt\.set\(e\.agentId/);
  // t-2021: an UNRELATED hook must not settle the draft while retryUnsubmittedEnter owns it —
  // see test/t2021-enter-retry.test.cjs for the behavioural coverage of that gate.
  assert.match(hive, /SUBMIT_EVIDENCE_EVENTS\.has\(e\.event\) && self\.ptyId && !isRetryingUnsubmitted\(self\.ptyId\)\) \{\s*settleAutomationDraft\(self\.ptyId\);/);
  assert.match(hive, /onPtyAutomationDraft\(\(ptyId\) => markAutomationDraft\(ptyId\)\)/);
});

test('terminal pool: the gate sees the automation draft, and the user\'s keystroke releases it', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /automationDraft: entry\.automationDraft/);
  assert.match(pool, /window\.cth\.writePty\(ptyId, data\);\s*entry\.automationDraft = false;/);
});

test('watchdog: nudgeWorker goes through typeAndSubmit with the hook evidence, holds and logs', () => {
  const main = code('src/main/index.ts');
  const body = main.slice(main.indexOf('function nudgeWorker('), main.indexOf('function runWorkerWakeBeat('));
  assert.match(body, /typeAndSubmit\(/);
  assert.match(body, /workerWake\.lastPromptSubmit\(agentId!\) >= since/);
  assert.match(body, /workerWake\.noteUnsubmitted\(agentId!\)/);
  assert.match(body, /send\('pty:automation-draft', ptyId\)/);
  assert.match(body, /log\('nudge'\)/);
  assert.match(body, /log\('deliver-unsubmitted'/);
  assert.match(body, /pastePayloadFor\(provider, text\)/, 'the Kimi/Codex bytes decision is untouched');
  assert.doesNotMatch(body, /setTimeout\(\(\) => \{\s*try \{\s*const submitted = ptyManager\.write/, 'the fire-and-forget Enter is gone');
  assert.match(main, /nudgeWorker\(ptyId, reg\.agents\[agentId\]\?\.provider, ids, agentId\)/);
  assert.match(main, /ipcMain\.handle\('hive:deliveryLog',[\s\S]{0,120}sanitizeDeliveryLog\(raw, 'renderer'\)/);
});

test('preload exposes the two channels', () => {
  const pre = code('src/preload/index.ts');
  // t-751: 400 -> 500, the signature gained 'deliver-failed' and its attempts/dropped fields.
  assert.match(pre, /hiveDeliveryLog: \([\s\S]{0,500}ipcRenderer\.invoke\('hive:deliveryLog', ev\)/);
  assert.match(pre, /ipcRenderer\.on\('pty:automation-draft', listener\)/);
});

// ------------------------------------------------ the third writer (hiddenClaude)

test('hiddenClaude evidence: only a NEW transcript with a user prompt counts, never a shared agent\'s', () => {
  const os = require('node:os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t591b-'));
  const oldHome = process.env.HOME;
  const oldProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir() reads USERPROFILE, not HOME, on win32 (t-2154)
  try {
    const T = loadTs('src/main/transcript.ts');
    const cwd = path.join(home, 'proj');
    const dir = path.join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    // A working agent in the same cwd: its transcript is full of user records (tool results).
    fs.writeFileSync(path.join(dir, 'agent.jsonl'), '{"type":"user","message":{"content":"tool result"}}\n');
    const known = T.transcriptFiles(cwd);
    assert.deepEqual([...known], ['agent.jsonl']);
    assert.equal(T.newTranscriptHasUserPrompt(cwd, known), false, 'the shared agent\'s records are not evidence');
    fs.writeFileSync(path.join(dir, 'hidden.jsonl'), '{"type":"queue-operation"}\n{"type":"user","isMeta":true}\n');
    assert.equal(T.newTranscriptHasUserPrompt(cwd, known), false, 'meta and non-user records are not a prompt');
    fs.appendFileSync(path.join(dir, 'hidden.jsonl'), '{"type":"user","message":{"content":"the check prompt"}}\n');
    assert.equal(T.newTranscriptHasUserPrompt(cwd, known), true);
    assert.equal(T.newTranscriptHasUserPrompt(path.join(home, 'nowhere'), new Set()), false);
  } finally {
    process.env.HOME = oldHome;
    if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('hiddenClaude: its prompt goes through typeAndSubmit with the new-transcript evidence', () => {
  const src = code('src/main/hiddenClaude.ts');
  const send = src.slice(src.indexOf('const sendPrompt = () =>'), src.indexOf('bootMaxTimer = setTimeout(sendPrompt'));
  assert.match(send, /typeAndSubmit\(/);
  assert.match(send, /submitted: \(\) => newTranscriptHasUserPrompt\(opts\.cwd, knownTranscripts\)/);
  assert.match(send, /\\x1b\[200~\$\{prompt\}\\x1b\[201~/, 'the bracketed paste bytes are unchanged');
  assert.doesNotMatch(send, /setTimeout\(\(\) => \{ if \(!settled\) ptyProc\.write\('\\r'\)/, 'the fire-and-forget Enter is gone');
  assert.match(src, /const knownTranscripts = transcriptFiles\(opts\.cwd\);/);
});

// -------------------------------- is the screen a real input prompt? (god 4f4bb1)

const DIALOG = 'Configuration error\n❯ 1. Exit and fix manually\n  2. Reset with default configuration\nEnter to confirm';
const cfgBlocker = (s) => (/Configuration error/.test(s) ? 'config-error dialog' : null);

test('blocked BEFORE the text: nothing is written at all', async () => {
  const t = fakeTui();
  const r = await SV.typeAndSubmit({ ...t.io, screen: () => DIALOG, blockers: [cfgBlocker] }, NUDGE);
  assert.deepEqual(r, { outcome: 'blocked', enters: 0, reason: 'config-error dialog', typed: false });
  assert.deepEqual(t.writes, []);
});

test('blocked BEFORE the Enter: the text went in, but no Enter answers the dialog', async () => {
  const t = fakeTui();
  let reads = 0;
  const r = await SV.typeAndSubmit({ ...t.io, screen: () => (reads++ === 0 ? '> ' : DIALOG), blockers: [cfgBlocker] }, NUDGE);
  assert.deepEqual(r, { outcome: 'blocked', enters: 0, reason: 'config-error dialog', typed: true });
  assert.deepEqual(t.writes, [NUDGE], 'no "\\r" was sent');
});

test('blocked before a RETRY: after an absorbed Enter a dialog appears, and no further Enter is sent', async () => {
  const t = fakeTui({ absorb: 99 });
  let enters = 0;
  const io = {
    ...t.io,
    write: (d) => { if (d === '\r') enters++; return t.io.write(d); },
    screen: () => (enters >= 1 ? DIALOG : '> '),
    blockers: [cfgBlocker]
  };
  const r = await SV.typeAndSubmit(io, NUDGE);
  assert.deepEqual(r, { outcome: 'blocked', enters: 1, reason: 'config-error dialog', typed: true });
  assert.deepEqual(t.writes, [NUDGE, '\r']);
});

test('the shared SUBMIT_BLOCKERS slot ships t-593\'s config-error blocker FIRST, then the menu blocker, and a blocker added there applies without touching the logic', async () => {
  // t-593 stage 2 put the config-error blocker ahead of t-591c's menu blocker (first
  // match wins, so a config-error screen fails as "config error", god's requirement).
  // t-2109 inserted the password-prompt blocker BETWEEN them: above the menu rule (a sudo screen
  // can carry a stale "Enter to …" footer, and the refusal must be attributed to the password),
  // and deliberately NOT above the config-error one, which keeps the top slot it was given.
  assert.deepEqual(SV.SUBMIT_BLOCKERS.map((b) => b.name), ['configErrorBlocker', 'PASSWORD_PROMPT_BLOCKER', 'INTERACTIVE_MENU_BLOCKER']);
  const shipped = [...SV.SUBMIT_BLOCKERS];
  SV.SUBMIT_BLOCKERS.push(cfgBlocker);
  try {
    const t = fakeTui();
    const r = await SV.typeAndSubmit({ ...t.io, screen: () => DIALOG }, NUDGE);
    assert.equal(r.outcome, 'blocked');
    assert.deepEqual(t.writes, []);
    const t2 = fakeTui();
    const ok = await SV.typeAndSubmit({ ...t2.io, screen: () => '> ' }, NUDGE);
    assert.equal(ok.outcome, 'submitted', 'a real prompt still submits');
  } finally {
    SV.SUBMIT_BLOCKERS.length = 0;
    SV.SUBMIT_BLOCKERS.push(...shipped); // restore what ships, never an empty list
  }
});

test('no screen source, or one that cannot be read, never blocks (fails open)', async () => {
  const t = fakeTui();
  assert.equal((await SV.typeAndSubmit({ ...t.io, blockers: [() => 'always'] }, NUDGE)).outcome, 'submitted');
  const t2 = fakeTui();
  const io = { ...t2.io, screen: () => { throw new Error('gone'); }, blockers: [() => 'always'] };
  assert.equal((await SV.typeAndSubmit(io, NUDGE)).outcome, 'submitted');
});

test('screenText strips escapes, so a blocker sees the words a dialog draws', () => {
  const raw = '\x1b[?25l\x1b[2J\x1b[1;1H\x1b[31mConfiguration\x1b[0m error\x1b]0;title\x07\r\n\x1b[?2004h';
  assert.equal(SV.screenText(raw).replace(/\s+/g, ' ').trim(), 'Configuration error');
});

test('queue: a blocked delivery is not acknowledged', async () => {
  let acked = 0;
  assert.equal(await deliverVerified(async () => ({ outcome: 'blocked' }), () => { acked++; }), 'blocked');
  assert.equal(acked, 0);
});

test('log: deliver-blocked carries a bounded reason with no control characters', () => {
  const ev = SV.sanitizeDeliveryLog({
    kind: 'deliver-blocked', agentId: 'jim', outcome: 'blocked', reason: 'config\x1b[31m dialog\n' + 'x'.repeat(300)
  }, 'watchdog');
  assert.equal(ev.kind, 'deliver-blocked');
  assert.equal(ev.outcome, 'blocked');
  assert.ok(ev.reason.length <= 120 && !/[\x00-\x1f]/.test(ev.reason));
});

test('all three writers give the check a screen, and each handles blocked', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /screen: \(\) => peekTerminalTail\(ptyId, 40\)\.join\('\\n'\)/);
  assert.match(hive, /verdict === 'blocked'\) \{/);
  const main = code('src/main/index.ts');
  const body = main.slice(main.indexOf('function nudgeWorker('), main.indexOf('function runWorkerWakeBeat('));
  assert.match(body, /screen: \(\) => screenText\(ptyManager\.tail\(ptyId\)\)/);
  assert.match(body, /r\.outcome === 'blocked'/);
  const hid = code('src/main/hiddenClaude.ts');
  assert.match(hid, /screen: \(\) => screenText\(screenTail\)/);
  assert.match(hid, /r\.outcome === 'blocked' && !settled/);
  assert.match(code('src/main/pty.ts'), /session\.tail = \(session\.tail \+ data\)\.slice\(-SCREEN_TAIL_CHARS\)/);
});

// ------------- never type onto a prompt that already holds text (the fork's live pile-up)

// The fork god's screen (research/munder-difflin/t591-fork-live-pileup-dwight.png): the
// boot '/remote-control Michael' never submitted and the next nudge was glued onto it,
// wrapped over three rows of the input box, with the cursor on the last one.
const RULE = '─'.repeat(60);
const NUDGE_TEXT = 'You have new hive inbox message(s) — at least: 2026-09-13T21-58-23-105Z-b62476. Read your inbox, act on what is pending there, and move handled ones to inbox/.done/.';
const FORK_ROWS = [
  '● I handled the 19:56Z standup, and the floor is still idle.',
  RULE,
  '❯ /remote-control MichaelYou have new hive inbox message(s) — at least: 2026-09-13T21-58-23-105Z-b62476. Read your inbox, act',
  '  on what is pending there, and move handled ones to',
  '  inbox/.done/.',
  RULE,
  '  ctx 57k/1000k (6%)                                        /rc',
  '  ▸▸ bypass permissions on (shift+tab to cycle)'
];
const EMPTY_ROWS = ['● done', RULE, '❯ Try "refactor <filepath>"', RULE, '  ? for shortcuts'];

test('the input box is read whole, even when the prompt wraps and the cursor is on its last row', () => {
  const block = TA.promptBlockFromRows(FORK_ROWS, 4);
  assert.ok(block.startsWith('/remote-control MichaelYou have new hive inbox'), block);
  assert.ok(block.endsWith('inbox/.done/.'), block);
  assert.equal(TA.promptBlockFromRows(EMPTY_ROWS, 2), 'Try "refactor <filepath>"');
  assert.equal(TA.promptBlockFromRows(['no box here', 'at all'], 1), null, 'no box: not evidence');
  // the Enter-as-newline state: text, then an empty row with the cursor on it
  const nl = [RULE, '❯ ' + NUDGE_TEXT.slice(0, 80), '  ' + NUDGE_TEXT.slice(80), '', RULE];
  assert.ok(TA.promptBlockFromRows(nl, 3).includes('inbox/.done/.'), 'the stuck text is seen from the empty cursor row');
});

test('pending automation text: held while the box shows its tail, released by the placeholder, bounded when unreadable', () => {
  const now = 1_000_000;
  const p = { tail: TA.pendingTail('/remote-control Michael'), at: now };
  assert.equal(TA.pendingStillOnPrompt(p, TA.promptBlockFromRows(FORK_ROWS, 4), now), true, 'still on the prompt');
  assert.equal(TA.pendingStillOnPrompt(p, TA.promptBlockFromRows(EMPTY_ROWS, 2), now), false, 'the placeholder never holds');
  assert.equal(TA.pendingStillOnPrompt(p, null, now + 1000), true, 'unreadable: held for a while');
  assert.equal(TA.pendingStillOnPrompt(p, null, now + TA.PENDING_UNREADABLE_MS), false, '…but not forever');
});

test('the fork, BEFORE vs AFTER: the boot slash command still on the prompt holds the nudge', () => {
  const now = 1_000_000;
  const box = TA.promptBlockFromRows(FORK_ROWS.slice(0, 2).concat(['❯ /remote-control Michael', RULE]), 2);
  const pending = { tail: TA.pendingTail('/remote-control Michael'), at: now };
  // before t-591b nothing marked the automated slash text, so the gate was open:
  assert.equal(TA.terminalAutomationBlock({ ...baseState }, now), null);
  // after: it is pending while the box shows it, so the gate holds the nudge
  const held = { ...baseState, automationDraft: TA.pendingStillOnPrompt(pending, box, now) };
  assert.equal(TA.terminalAutomationBlock(held, now), 'draft');
});

test('typeAndSubmit: a slash command already on the prompt -> nothing is typed (even with no pending mark)', async () => {
  const t = fakeTui();
  const r = await SV.typeAndSubmit({ ...t.io, promptBlock: () => '/remote-control Michael' }, NUDGE);
  // t-851: the shape now also names WHICH command is in the way (boxVerb), so a refusal in
  // log.jsonl can be attributed to the compaction or to god's boot /remote-control. Kept as a
  // whole-shape assertion on purpose: a new field must be declared here, not slip in unnoticed.
  assert.deepEqual(r, {
    outcome: 'blocked', enters: 0, reason: 'a slash command is already on the prompt',
    typed: false, boxVerb: '/remote-control'
  });
  assert.deepEqual(t.writes, []);
});

test('typeAndSubmit: a slash line that is not ours at Enter time -> no Enter; our own slash command still runs', async () => {
  const t = fakeTui();
  let reads = 0;
  const r = await SV.typeAndSubmit({ ...t.io, promptBlock: () => (reads++ === 0 ? '' : '/model' + NUDGE) }, NUDGE);
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.typed, true);
  // t-851: the leading whitespace-delimited token, verbatim — here the fixture glues the nudge
  // straight onto the command, so the verb comes out glued too ('/modelYou…'). That is deliberate:
  // the glue is the stacking failure this module exists to prevent, and a verb invented by
  // stopping at the first "implausible" character would hide it (and would mangle a legitimate
  // mixed-case custom command). Real payloads have a space: '/compact …' -> '/compact'.
  assert.equal(r.boxVerb, '/modelYou', 't-851: the foreign command is named, not just "a slash command"');
  assert.equal(SV.slashVerb('/compact Keep the current task, recent decisions'), '/compact');
  assert.equal(SV.slashVerb('/remote-control Michael'), '/remote-control');
  assert.equal(SV.slashVerb('not a command at all'), '', 'non-slash text yields no verb');
  assert.equal(SV.slashVerb('/x'.padEnd(80, 'y')).length, 32, 'bounded at 32 chars');
  assert.deepEqual(t.writes, [NUDGE], 'no "\\r" under someone else\'s slash command');
  // t-851: THIS HALF USED TO PIN THE BUG. Our own /compact is sent with no hook evidence
  // (shouldVerifySubmit excludes slash commands) and the box below STILL SHOWS IT, and the old
  // code reported 'unverified' after exactly one Enter — the caller then acknowledged it, dropped
  // it from the queue and wrote the compaction latch for a command that never ran. Measured on
  // 0.4.656: 123/123 real /compact deliveries came out exactly like this. Now the box is the
  // evidence the hook cannot give, so a stuck command is RETRIED and reported unsubmitted.
  const t2 = fakeTui();
  const { submitted: _noEvidence, ...io2 } = t2.io;
  const own = await SV.typeAndSubmit({ ...io2, promptBlock: () => (t2.writes.some((w) => w !== '\r') ? '/compact' : '') }, '/compact');
  assert.equal(own.outcome, 'unsubmitted', 'a slash command still on the prompt is NOT a delivery');
  assert.ok(own.enters > 1, `the Enter is retried while our command sits there (enters=${own.enters})`);
  assert.equal(t2.writes.filter((w) => w === '/compact').length, 1, 'the text is never retyped');
});

test('wiring: the renderer passes the input box and marks every unverified Claude type as pending', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /promptBlock: \(\) => terminalPromptBlock\(ptyId\)/);
  assert.match(hive, /provider === 'claude' && result\.outcome !== 'submitted' && !\(result\.outcome === 'blocked' && !result\.typed\)\) \{\s*markAutomationPending\(ptyId, text\);/);
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /const box = promptBlock\(entry\);\s*pending = pendingStillOnPrompt\(entry\.automationPending, box, now\);/);
  assert.match(pool, /automationDraft: entry\.automationDraft \|\| pending/);
  // t-591b: when the tail leaves a readable box, the gate settles a stuck draft via
  // the pure helper (behaviourally tested below), so a missing hook can't strand it.
  assert.match(pool, /settleDraftIfScreenTookIt\(entry, box, pending\);/);
  // The draft lifecycle is delegated to automationDraft.ts, so the pool's field
  // mutations run the tested pure code, not a private copy.
  assert.match(pool, /import \{[^}]*\bsettleDraft\b[^}]*\btakeLate\b[^}]*\} from '\.\/automationDraft'/);
  assert.match(pool, /export function settleAutomationDraft[\s\S]{0,160}?settleDraft\(entry, via\);/);
  assert.match(pool, /export function takeLateSubmitted[\s\S]{0,160}?return takeLate\(entry\);/);
  assert.match(pool, /export function markAutomationDraft[\s\S]{0,120}?markDraft\(entry, messageId\);/);
  // automationPending is still released by the keystroke, the gate, Ctrl-U and
  // reset (the submit-hook clearing moved into automationDraft.settleDraft).
  assert.equal((pool.match(/entry\.automationPending = undefined;/g) || []).length >= 4, true, 'released by keystroke, gate, Ctrl-U and reset');
});

// ------- t-591c: Claude Code's interactive menus are not an input prompt (god 03fd8c)

const MENU_SCREENS = {
  'config-error dialog': 'Configuration error\nThe configuration file contains invalid JSON.\n❯ 1. Exit and fix manually\n  2. Reset with default configuration\nEnter to confirm · Esc to cancel',
  'folder-trust dialog': 'Quick safety check: Is this a project you created or one you trust?\n❯ No, exit\n  Yes, I trust this folder\nEnter to confirm · Esc to cancel',
  'browser-tools dialog (flattened)': 'Turnbrowsertoolsoffforfuturesessionswith/chrome.\n❯No,keepbrowsertoolsoff\nYes,usemybrowser\nEntertoconfirm·Esctokeepbrowsertoolsoff',
  'Remote Control menu': 'Remote Control\n❯ Disconnect\n  Show QR code\n  Continue\nEnter to select · Esc to go back'
};
const PROMPT_SCREENS = {
  'idle prompt with its placeholder': '● done\n' + RULE + '\n❯ Try "refactor <filepath>"\n' + RULE + '\n  ? for shortcuts',
  'bypass-permissions footer': RULE + '\n❯ \n' + RULE + '\n  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  'multi-line draft': RULE + '\n❯ line one\n  line two\n' + RULE + '\n  ctrl+g to edit in Vim',
  'a menu that closed 12+ lines up': 'Enter to select · Esc to go back\n'
    + Array.from({ length: 12 }, (_, i) => `● output line ${i}`).join('\n') + '\n' + RULE + '\n❯ \n' + RULE
};

test('the default menu blocker stops at every Claude Code menu/dialog seen live', () => {
  for (const [name, screen] of Object.entries(MENU_SCREENS)) {
    assert.ok(SV.INTERACTIVE_MENU_BLOCKER(screen), name);
  }
});

test('the default menu blocker never stops at a real input prompt, nor at a menu that closed further up', () => {
  for (const [name, screen] of Object.entries(PROMPT_SCREENS)) {
    assert.equal(SV.INTERACTIVE_MENU_BLOCKER(screen), null, name);
  }
});

// t-591c BLOCK (Kelly): the watchdog/hidden screen is screenText(tail), an APPEND-ONLY
// stream, not a rendered grid. When a menu closes and Claude Code redraws the ordinary
// input box just below it, the footer is STILL in the last 12 lines — but the input box
// was drawn after it, so the menu is gone. These would false-hold an IDLE agent's nudges
// forever under the old last-12-lines-contains-footer check.
const CLOSED_MENU_STREAMS = {
  'menu closed, then a 4-row prompt redraw':
    'Enter to confirm · Esc to cancel\n' + RULE + '\n❯ \n' + RULE + '\n  ? for shortcuts',
  'menu closed, then a 6-row prompt redraw':
    'Enter to select · Esc to go back\n● done\n' + RULE + '\n❯ line one\n  line two\n' + RULE + '\n  ? for shortcuts',
  'menu closed, flattened redraw (cursor moves, no newlines)':
    'Enter to confirm · Esc to cancel' + RULE + '❯ ' + RULE + '  ? for shortcuts'
};

test('t-591c: a menu that CLOSED and left its footer in the output stream no longer holds delivery', () => {
  for (const [name, screen] of Object.entries(CLOSED_MENU_STREAMS)) {
    assert.equal(SV.INTERACTIVE_MENU_BLOCKER(screen), null, name);
  }
});

test('t-591c: a LIVE menu on the same stream (its footer the last thing drawn) still blocks', () => {
  // The discriminator is only "was an input box drawn after the footer", so a real open
  // menu — footer last, no ❯/rule/shortcuts after it — must still block on the stream shape.
  for (const [name, screen] of Object.entries(MENU_SCREENS)) {
    assert.ok(SV.INTERACTIVE_MENU_BLOCKER(screen), `still blocks: ${name}`);
  }
  // And a menu whose footer trails a fresh chunk of menu output (no input box after it).
  assert.ok(SV.INTERACTIVE_MENU_BLOCKER(
    RULE + '\n❯ old prompt\n' + RULE + '\nRemote Control\n❯ Disconnect\n  Continue\nEnter to select · Esc to go back'
  ), 'a menu reopened after an old prompt still blocks');
});

test('the escalation (fork #54): a stacked "/" text is never submitted as a command', async () => {
  // 1) the boot '/remote-control Michael' sits unsent in the box; 2)+3) two nudges arrive:
  for (let i = 0; i < 2; i++) {
    const t = fakeTui();
    const r = await SV.typeAndSubmit({ ...t.io, promptBlock: () => '/remote-control Michael' }, NUDGE);
    assert.equal(r.outcome, 'blocked');
    assert.deepEqual(t.writes, [], 'nothing is stacked on the slash command');
  }
  // 4) with the Remote Control menu open, not even our own slash command gets a keystroke
  const t = fakeTui();
  const r = await SV.typeAndSubmit({ ...t.io, screen: () => MENU_SCREENS['Remote Control menu'] }, '/remote-control Michael');
  assert.equal(r.outcome, 'blocked');
  assert.match(r.reason, /interactive menu/);
  assert.deepEqual(t.writes, [], 'no text and no Enter into the menu');
});

// ------- t-591b: the automation-draft lifecycle (Kelly's BLOCK on 539a826) -------
// terminalPool.ts owns the live pool + xterm reads and delegates every field
// transition to automationDraft.ts (asserted above); these drive that pure code.

test('t-591b late-ack: a submit hook settles an unsubmitted draft; the drain acks its item ONCE, never retyping', () => {
  // Unsubmitted: the drain marked the message a draft (markAutomationDraft -> markDraft).
  const s = { automationDraft: false };
  AD.markDraft(s, 'q-1');
  assert.equal(s.automationDraft, true, 'the draft holds further writes');
  assert.equal(AD.takeLate(s), undefined, 'nothing to acknowledge while it is still stuck');

  // The UserPromptSubmit hook arrives (settleAutomationDraft -> settleDraft).
  AD.settleDraft(s);
  assert.equal(s.automationDraft, false, 'the hold is released');

  // The NEXT drain tick: takeLateSubmitted returns the id and the drain
  // acknowledges THAT item (isLateSubmitted true) without typing it again.
  const late = AD.takeLate(s);
  assert.equal(late, 'q-1');
  assert.equal(isLateSubmitted(late, 'q-1'), true, 'this is the settled item -> ack, no write');
  assert.equal(AD.takeLate(s), undefined, 'the late id is consumed exactly once');
});

test('t-591b late-ack: the acknowledgement is for the SETTLED item only, not whatever sits at the queue head', () => {
  assert.equal(isLateSubmitted(undefined, 'q-1'), false, 'no late id -> type it, do not ack');
  assert.equal(isLateSubmitted('q-1', 'q-1'), true);
  assert.equal(isLateSubmitted('q-1', 'q-2'), false, 'a different item must never be acked as this one');
});

test('t-591b stuck-queue fix: with NO hook, our tail leaving a READABLE box settles the draft', () => {
  const now = 1_000_000;
  const pending = { tail: TA.pendingTail('/remote-control Michael'), at: now };
  // Unsubmitted: submitToPty marked the text pending AND the drain marked it a draft.
  const s = { automationDraft: false, automationPending: pending };
  AD.markDraft(s, 'q-7');

  // Later, no hook ever came, but the box is READABLE and no longer shows our tail
  // (an empty prompt shows the placeholder, which never matches) -> the text was taken.
  const emptyBox = TA.promptBlockFromRows(EMPTY_ROWS, 2);
  assert.notEqual(emptyBox, null, 'the placeholder box is readable');
  const stillThere = TA.pendingStillOnPrompt(pending, emptyBox, now);
  assert.equal(stillThere, false, 'the tail is gone from the readable box');

  AD.settleDraftIfScreenTookIt(s, emptyBox, stillThere);
  assert.equal(s.automationDraft, false, 'the screen settled the draft, like a hook would');
  assert.equal(s.automationPending, undefined, 'the pending mark is cleared too');
  assert.equal(AD.takeLate(s), 'q-7', 'the item goes to the late-ack path: acked once, never retyped');
});

test('t-591b stuck-queue fix: an UNREADABLE screen is NOT evidence — the draft keeps holding', () => {
  const s = { automationDraft: false };
  AD.markDraft(s, 'q-8');
  AD.settleDraftIfScreenTookIt(s, null, false);      // box null (unreadable), tail "gone"
  assert.equal(s.automationDraft, true, 'no positive evidence -> still held, never double-typed');
  assert.equal(AD.takeLate(s), undefined, 'nothing acked off an unseen screen');
});

test('t-591b stuck-queue fix: a box that STILL shows our tail does not settle the draft', () => {
  const now = 1_000_000;
  const pending = { tail: TA.pendingTail('/remote-control Michael'), at: now };
  const s = { automationDraft: false, automationPending: pending };
  AD.markDraft(s, 'q-9');
  const box = TA.promptBlockFromRows(FORK_ROWS, 4);   // our text is still on the prompt
  const stillThere = TA.pendingStillOnPrompt(pending, box, now);
  assert.equal(stillThere, true);
  AD.settleDraftIfScreenTookIt(s, box, stillThere);
  assert.equal(s.automationDraft, true, 'the text is still on screen -> keep holding');
  assert.equal(AD.takeLate(s), undefined);
});

test('t-591b: settleDraft with no draft only clears the pending mark (idempotent)', () => {
  const s = { automationDraft: false, automationPending: { tail: 'x', at: 1 }, lateSubmittedId: undefined };
  AD.settleDraft(s);
  assert.equal(s.automationPending, undefined, 'a turn was taken: the pending mark drops');
  assert.equal(s.lateSubmittedId, undefined, 'but nothing is queued for a late ack when there was no draft');
});

// ── t-593f (Kelly's BLOCK on ce181cb): a verified OWN slash retries only while the box
// still shows it — never a blind Enter onto an empty box or a person's half-typed text ──
// A verified slash is never hook-verified (submitted() never true), so the retry loop must
// re-read the box each time and stop the moment our command has left the prompt.
function slashTui(boxAfter) {
  const t = { writes: [], enters: 0 };
  t.io = {
    write(d) { t.writes.push(d); if (d === '\r') t.enters++; return { ok: true }; },
    sleep: async () => {},
    submitted: () => false,                 // a slash command fires no UserPromptSubmit hook
    screen: () => 'a plain input prompt',   // no menu / dialog
    // '' before the text is typed (empty prompt, so nothing blocks); `boxAfter` once it is.
    promptBlock: () => (t.writes.some((w) => w !== '\r') ? boxAfter : '')
  };
  return t;
}
const SLASH = '/remote-control Michael';

test('t-593f (A) / t-851: a box that NEVER showed our text is not evidence -> unverified, one Enter', async () => {
  // This fixture's box is empty before AND after the text is typed, i.e. the TUI never echoed —
  // which is precisely the stalled case Jim's review found (C1). An empty box only means "it
  // submitted" once we have SEEN our text in it; without the echo, emptiness says nothing, and
  // calling it 'submitted' is what reported success for a command sitting unsent on the prompt.
  const t = slashTui('');
  const r = await SV.typeAndSubmit(t.io, SLASH);
  assert.deepEqual(r, { outcome: 'unverified', enters: 1 });
  assert.deepEqual(t.writes, [SLASH, '\r'], 'the command + ONE Enter — no blind retry onto the empty box');
});

test('t-593f (A2) / t-851: ECHOED and then empty -> that IS the submit', async () => {
  // The success path the assertion above used to stand in for: the box shows our command (the TUI
  // drew it), and after the Enter it is empty. Our text left the prompt and nothing replaced it.
  const t = slashTui('');
  let entered = false;
  t.io.write = ((orig) => (d) => { if (d === '\r') entered = true; return orig(d); })(t.io.write);
  t.io.promptBlock = () => (entered ? '' : (t.writes.some((w) => w !== '\r') ? SLASH : ''));
  const r = await SV.typeAndSubmit(t.io, SLASH);
  assert.deepEqual(r, { outcome: 'submitted', enters: 1 });
  assert.deepEqual(t.writes, [SLASH, '\r'], 'still no blind retry');
});

test('t-593f (B): our slash ran and a PERSON is now typing -> their text is never submitted', async () => {
  // t-851 C4: the box must show OUR command first (the echo), or the run exits on the no-echo path
  // and this stops measuring "different is not empty" — which is the distinction it exists for.
  const t = slashTui('can you check the failing build');
  const entered = () => t.writes.includes('\r');
  const typed = () => t.writes.some((w) => w !== '\r');
  t.io.promptBlock = () => (!typed() ? '' : entered() ? 'can you check the failing build' : SLASH);
  const r = await SV.typeAndSubmit(t.io, SLASH);
  assert.equal(r.outcome, 'unverified');
  assert.equal(r.enters, 1);
  assert.deepEqual(t.writes, [SLASH, '\r'], "no retry Enter fires onto the person's half-typed line");
});

test('t-593f (C): the Enter was absorbed and our slash is STILL in the box -> the retry fires (Bug 1 keeps working)', async () => {
  const t = slashTui(SLASH); // still on the prompt, exactly our command
  const r = await SV.typeAndSubmit(t.io, SLASH);
  assert.equal(r.outcome, 'unsubmitted');
  assert.ok(r.enters > 1, `the retry re-fires the Enter while our slash sits on the prompt (enters=${r.enters})`);
});

test('t-593f (C2): an UNREADABLE box during a slash retry fails closed -> unverified, no blind Enter', async () => {
  const t = slashTui(SLASH);
  t.io.promptBlock = () => (t.writes.some((w) => w !== '\r') ? null : ''); // readable empty, then unreadable
  const r = await SV.typeAndSubmit(t.io, SLASH);
  assert.equal(r.outcome, 'unverified');
  assert.deepEqual(t.writes, [SLASH, '\r'], 'an unreadable box stops the slash retry, never a blind Enter');
});

// ═══════════════════════════════════════════════════════════════════════════
// t-896: BOUNDED HOLD ON 'unverified' — the accumulation bug.
//
// Before this card, 'unverified' (the ONLY outcome a provider with no verification
// at all — Codex, Kimi — can ever get) fell straight through deliverVerified's
// acknowledge() and nudgeWorker's success `else` branch, exactly like 'submitted'.
// If the Enter was actually absorbed, the stuck text sat on the prompt while the
// queue kept ACKing "delivered" and typing MORE messages on top of it — the
// reported bug (research/munder-difflin/t896-enter-ryan.md). god's decision:
// - a generic, provider-agnostic positive signal (draftConsumedByScreen /
//   awaitDraftConsumed): does our typed text still appear ANYWHERE in the recent
//   screen/tail? No box-layout assumption (Claude's own hook stays the STRONGER
//   evidence when it exists; this is the floor for everyone else).
// - a BOUNDED hold: 'unverified' no longer retypes or acks immediately, coalesces
//   further attempts (via the SAME automationDraft/unsubmittedAt gates 'unsubmitted'
//   already used), and either settles on positive evidence or RELEASES anyway once
//   DRAFT_HOLD_TIMEOUT_MS passes — an INDEFINITE hold was explicitly rejected
//   (it would make Codex/Kimi delivery never complete, worse than the bug).
// - a released hold is NEVER logged as 'submitted': holdResolution:'released' is
//   its own honest marker, so phase A2's telemetry is never corrupted by a lucky
//   guess masquerading as a confirmed delivery.
// - a wedge alert only after 3 consecutive un-confirmed releases for the SAME
//   agent, never for one unlucky message.
// ═══════════════════════════════════════════════════════════════════════════

test('t-896: DRAFT_HOLD_TIMEOUT_MS is a deliberate multiple of the measured Claude retry math, not a guess', () => {
  // Claude's own hook-verified path already spends up to SUBMIT_VERIFY_MS plus two
  // backed-off retries (retryGapMs, then double) in the worst case before it knows
  // either way — the only measured reference this file has. The generic, no-hook
  // hold gets more than double that, since a screen redraw can lag a hook by an
  // amount nothing here has measured yet.
  const claudeWorstCaseMs = SV.SUBMIT_VERIFY_MS + SV.ENTER_RETRY_GAP_MS + SV.ENTER_RETRY_GAP_MS * 2;
  assert.ok(SV.DRAFT_HOLD_TIMEOUT_MS > claudeWorstCaseMs * 2,
    `DRAFT_HOLD_TIMEOUT_MS (${SV.DRAFT_HOLD_TIMEOUT_MS}) should give a no-hook provider comfortably more headroom than Claude's own worst case (${claudeWorstCaseMs}), not less`);
});

test('t-896: draftTail is the last 16 non-whitespace characters (a wrapped line breaks anywhere)', () => {
  assert.equal(SV.draftTail('hello world'), 'helloworld');
  assert.equal(SV.draftTail('a'.repeat(30) + 'BBBBBBBBBBBBBBBB'), 'BBBBBBBBBBBBBBBB', 'exactly 16 chars, bounded, not the whole text');
  assert.equal(SV.draftTail('  spread   across   lines  '), 'spreadacrosslines'.slice(-16));
});

test('t-896: draftConsumedByScreen — present tail is NOT consumed, absent tail IS, empty tail always is', () => {
  assert.equal(SV.draftConsumedByScreen('still here: MYTAIL1234', 'MYTAIL1234'), false);
  assert.equal(SV.draftConsumedByScreen('nothing relevant', 'MYTAIL1234'), true);
  assert.equal(SV.draftConsumedByScreen('anything at all', ''), true, 'nothing typed -> nothing to find evidence for');
  // Whitespace-insensitive, same reasoning as submitVerify's own internal `squash` (a
  // wrapped/re-flowed line breaks anywhere).
  assert.equal(SV.draftConsumedByScreen('MY   \n  TAIL1234 still wrapped', 'MYTAIL1234'), false);
});

test('t-896: awaitDraftConsumed resolves consumed:true promptly once the screen shows the tail gone', async () => {
  let polls = 0;
  const screen = () => { polls++; return polls < 3 ? 'still here MYTAIL' : 'gone now'; };
  const r = await SV.awaitDraftConsumed(screen, 'MYTAIL', { pollMs: 10, timeoutMs: 1000, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) });
  assert.equal(r.consumed, true);
  assert.ok(r.ms < 1000, 'must not wait out the full timeout once evidence arrives');
});

test('t-896: awaitDraftConsumed releases at the timeout when the tail never leaves the screen', async () => {
  const r = await SV.awaitDraftConsumed(() => 'still here MYTAIL', 'MYTAIL', { pollMs: 20, timeoutMs: 100, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) });
  assert.deepEqual(r, { consumed: false, ms: 100 });
});

test('t-896: awaitDraftConsumed fails safe (treats a throwing screen() as still-there, never a false positive)', async () => {
  let calls = 0;
  const screen = () => { calls++; if (calls === 1) throw new Error('boom'); return 'gone'; };
  const r = await SV.awaitDraftConsumed(screen, 'MYTAIL', { pollMs: 10, timeoutMs: 1000, sleep: (ms) => new Promise((res) => setTimeout(res, ms)) });
  assert.equal(r.consumed, true, 'the SECOND, working poll still finds the evidence');
  assert.ok(calls >= 2);
});

test('t-896: sanitizeDeliveryLog carries draftConsumedMs/draftConsumed/holdResolution, bounded and never confused with outcome', () => {
  const ev = SV.sanitizeDeliveryLog({
    kind: 'deliver', agentId: 'ryan', outcome: 'unverified', draftConsumed: false, draftConsumedMs: 6000,
    holdResolution: 'released'
  }, 'watchdog');
  assert.deepEqual(ev, {
    kind: 'deliver', path: 'watchdog', agentId: 'ryan', outcome: 'unverified',
    draftConsumed: false, draftConsumedMs: 6000, holdResolution: 'released'
  });
  assert.notEqual(ev.outcome, 'submitted', 'a released hold must never be logged as a real submit');
  // Bounds and shape, same rigor as the existing echoMs/echoTimedOut fields just above this.
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'deliver', agentId: 'x', draftConsumedMs: -1 }, 'renderer').draftConsumedMs, undefined);
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'deliver', agentId: 'x', draftConsumedMs: 70_000 }, 'renderer').draftConsumedMs, undefined);
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'deliver', agentId: 'x', holdResolution: 'submitted' }, 'renderer').holdResolution, undefined, 'only the two real values pass');
});

// ---------------------------------------------------- deliverVerified: the classification

test('t-896: deliverVerified reports \'unverified\' distinctly — NOT acknowledged, unlike the old fold-into-delivered behaviour', async () => {
  let acked = false;
  const verdict = await deliverVerified(async () => ({ outcome: 'unverified' }), () => { acked = true; });
  assert.equal(verdict, 'unverified');
  assert.equal(acked, false, 'the accumulation bug: acknowledging here means the queue moves on before we know anything went in');
});

test('t-896: deliverVerified still acknowledges a genuinely submitted delivery immediately, unaffected', async () => {
  let acked = false;
  const verdict = await deliverVerified(async () => ({ outcome: 'submitted' }), () => { acked = true; });
  assert.equal(verdict, 'delivered');
  assert.equal(acked, true);
});

// ------------------------------------------------------- the coalescing gate (Ryan's repro)

test('t-896 Ryan\'s repro: a held unverified draft coalesces N further attempts — exactly ONE write, ZERO re-types, one held item', async () => {
  // Composes the REAL pieces useHive.ts's dispatch() wires together: the automation-draft
  // gate (terminalAutomation.ts's canAutomateTerminal, which is what isTerminalAutomationSafe
  // — terminalPool.ts, xterm-dependent, not loadable here — reduces to for a plain state) and
  // the draft bookkeeping (automationDraft.ts's markDraft/settleDraft/takeLate). This is their
  // composition exactly as the drain performs it, without needing a live xterm pool.
  const s = { automationDraft: false };
  const automationSafe = () => TA.canAutomateTerminal({
    exited: false, pickerOpen: false, inputDirty: false, settleUntil: 0, automationDraft: s.automationDraft
  });
  let writes = 0;
  const attempt = async () => {
    if (!automationSafe()) return 'coalesced'; // isTerminalAutomationSafe -> dispatch returns { sent: false }
    const verdict = await deliverVerified(async () => { writes++; return { outcome: 'unverified' }; }, () => {});
    if (verdict === 'unverified') AD.markDraft(s, 'q-1');
    return verdict;
  };

  assert.equal(await attempt(), 'unverified');
  assert.equal(writes, 1);

  // A burst of further nudges/messages targeting the SAME pty while the draft is held —
  // Ryan's exact repro shape (a stuck draft plus N later attempts).
  for (let i = 0; i < 5; i++) {
    assert.equal(await attempt(), 'coalesced', `attempt ${i + 2} must coalesce, never retype, while the draft is held`);
  }
  assert.equal(writes, 1, 'a burst of N further attempts must never retype — exactly the accumulation bug this card fixes');
  assert.equal(s.automationDraft, true, 'still held');
  assert.equal(AD.takeLate(s), undefined, 'nothing acknowledged yet — the item is still queued, not dropped');

  // Positive evidence arrives (this is what awaitDraftConsumed resolving consumed:true, or a
  // hook, triggers): settle, and the NEXT drain pass late-acks exactly this item, once.
  AD.settleDraft(s);
  assert.equal(automationSafe(), true, 'the pty is free again for the next queued item');
  assert.equal(AD.takeLate(s), 'q-1', 'acknowledged exactly once, via the existing late-ack path — never retyped');
});

test('t-896: a held draft that times out with NO evidence still releases (never an indefinite hold)', async () => {
  // Same composition as above, but the hold resolves via awaitDraftConsumed's timeout rather
  // than a hook/screen settle. god's decision: release anyway (an indefinite hold would make a
  // no-verification provider's delivery never complete) — but honestly, never as 'submitted'.
  const s = { automationDraft: false };
  AD.markDraft(s, 'q-2');
  const { consumed, ms } = await SV.awaitDraftConsumed(() => 'still here MYTAIL', 'MYTAIL', {
    pollMs: 10, timeoutMs: 50, sleep: (r) => new Promise((res) => setTimeout(res, r))
  });
  assert.equal(consumed, false);
  AD.settleDraft(s); // the hold lifts either way — see useHive.ts's `.then` continuation
  assert.equal(s.automationDraft, false, 'released, not stuck forever');
  assert.equal(AD.takeLate(s), 'q-2', 'still acknowledged — an unconditional hold is worse than the bug it fixes');
  const ev = SV.sanitizeDeliveryLog({
    kind: 'deliver', agentId: 'a', outcome: 'unverified', draftConsumed: consumed, draftConsumedMs: ms, holdResolution: 'released'
  }, 'renderer');
  assert.equal(ev.holdResolution, 'released');
  assert.notEqual(ev.outcome, 'submitted', 'never mislabeled as a real submit');
});

// ------------------------------------------------------------- the watchdog's release counter

test('t-896: WorkerWakeWatchdog counts CONSECUTIVE unverified releases per agent, resets on any settle', () => {
  const w = new WorkerWakeWatchdog();
  const r1 = w.noteUnverifiedReleased('alice', 1000);
  const r2 = w.noteUnverifiedReleased('alice', 2000);
  const r3 = w.noteUnverifiedReleased('alice', 3000);
  assert.deepEqual([r1.count, r2.count, r3.count], [1, 2, 3]);
  assert.deepEqual([r1.firstAt, r2.firstAt, r3.firstAt], [1000, 1000, 1000], 'the streak keeps its ORIGINAL start time, so a repeated wedge-alert call is idempotent (same episode, same card id)');
  w.noteUnverifiedSettled('alice');
  const r4 = w.noteUnverifiedReleased('alice', 4000);
  assert.equal(r4.count, 1, 'a confirmed settle resets the streak');
  assert.equal(r4.firstAt, 4000, 'a NEW streak gets a NEW start time');
});

test('t-896: WorkerWakeWatchdog release-count and hold are independent per agent', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnverifiedReleased('alice');
  assert.equal(w.noteUnverifiedReleased('bob').count, 1, 'bob is unaffected by alice\'s streak');
});

test('t-896: settleUnverifiedHold releases the screenReady gate (the pull check the watchdog uses before nudging again)', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('alice', 0);
  assert.deepEqual(w.decide([fact()], 1_000_000), [], 'held, same gate 591b\'s unsubmitted case already used');
  w.settleUnverifiedHold('alice');
  assert.deepEqual(w.decide([fact()], 1_000_000), ['alice'], 'released — the watchdog may nudge alice again');
});

test('t-896: forget() also drops the unverified-release streak, not just the hold', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnverifiedReleased('alice');
  w.forget('alice');
  const r = w.noteUnverifiedReleased('alice', 5000);
  assert.equal(r.count, 1, 'forgotten -> a fresh streak, not a continuation of the old one');
});

// -------------------------------------------------------------------- the wiring (source pins)

test('t-896 wiring: queueDelivery distinguishes unverified from delivered', () => {
  const qd = code('src/renderer/src/hooks/queueDelivery.ts');
  assert.match(qd, /if \(result\.outcome === 'unverified'\) return 'unverified';/);
});

test('t-896 wiring: the renderer drain holds an unverified delivery exactly like unsubmitted, then polls for the generic evidence', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /verdict === 'unverified'\) \{\s*markAutomationDraft\(target\.ptyId, next\.id\);/);
  assert.match(hive, /awaitDraftConsumed\(\(\) => peekTerminalTail\(ptyId, 40\)\.join\('\\n'\), typed,/);
  assert.match(hive, /settleAutomationDraft\(ptyId, consumed \? 'consumed' : 'released'\);/);
  assert.match(hive, /holdResolution: consumed \? 'consumed' : 'released'/);
});

test('t-896 wiring: nudgeWorker holds an unverified nudge, pushes the draft notice, and polls the SAME generic evidence', () => {
  const main = code('src/main/index.ts');
  const body = main.slice(main.indexOf('function nudgeWorker('), main.indexOf('function runWorkerWakeBeat('));
  assert.match(body, /r\.outcome === 'unverified'\) \{/);
  assert.match(body, /workerWake\.noteUnsubmitted\(agentId\)/);
  assert.match(body, /awaitDraftConsumed\(\(\) => screenText\(ptyManager\.tail\(ptyId\)\), text,/);
  assert.match(body, /workerWake\.settleUnverifiedHold\(agentId\)/);
  assert.match(body, /workerWake\.noteUnverifiedReleased\(agentId\)/);
  assert.match(body, /count >= 3\) askAboutTerminalWedge\(/, 'the wedge alert fires only after repeated unconfirmed releases, never one');
});

test('t-896 wiring: the renderer\'s OWN hold (unverified too, not just unsubmitted) reaches the watchdog\'s shared gate', () => {
  const main = code('src/main/index.ts');
  assert.match(main, /ev\.kind === 'deliver-unsubmitted'\) workerWake\.noteUnsubmitted\(ev\.agentId\)/, 'closes the ownership gap: the watchdog must learn about a hold the RENDERER started too');
  assert.match(main, /workerWake\.settleUnverifiedHold\(ev\.agentId\)/, 'and a renderer-side settle releases the watchdog\'s mirrored hold');
});
