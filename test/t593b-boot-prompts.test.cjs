'use strict';

/**
 * t-593b (Kelly's BLOCK on d95f14d): god's ONE-SHOT boot prompts must survive a boot
 * that races Claude Code's "Configuration error" dialog.
 *
 * The submit blocker (t-593b) correctly refuses to type onto that dialog — outcome
 * 'blocked', nothing typed — but the boot chain used to `await submitToPty` and ignore
 * the outcome, so /remote-control (every boot) and the orientation (fresh boots) were
 * DROPPED, and pty.ts's restarter brought claude back with none of them. submitBootPrompts
 * re-sends each refused prompt, in order, once it actually lands (after the restarter
 * clears the dialog), each exactly once.
 *
 * The helper is pure, so it loads without React/xterm; the boot chain (useHive.ts) is a
 * hook, checked by a source assert.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const { submitBootPrompts, bootSubmitAttempts, BOOT_SUBMIT_MARGIN_MS } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
const G = loadTs('src/shared/claudeConfigGuard.ts');
const RS = loadTs('src/main/configErrorRestart.ts');
// t-593f: the automation-draft lifecycle the boot chain now holds a boot prompt with.
const AD = loadTs('src/renderer/src/components/automationDraft.ts');

const noSleep = async () => {};
const opts = (over = {}) => ({ attempts: 25, retryMs: 1, sleep: noSleep, cancelled: () => false, ...over });

// t-593d: the retry wait the god boot chain really uses (read from useHive.ts, a hook).
const hiveRetryMs = () => {
  const m = code('src/renderer/src/hooks/useHive.ts').match(/const GOD_BOOT_RETRY_MS = ([\d_]+);/);
  assert.ok(m, 'GOD_BOOT_RETRY_MS is declared in useHive.ts');
  return Number(m[1].replace(/_/g, ''));
};

test('t593d/t593e: the boot loop outlasts the restarter — its sleeps alone cover the watch + the restarter\'s whole budget (10 min of 1 s checks + one more poll + one 500 ms confirmation = 601.5 s), and it stays bounded', () => {
  const budget = RS.GIVE_UP_MS + G.CONFIG_POLL_MS + G.CONFIG_CONFIRM_MS;
  assert.equal(budget, 601_500, 'the restarter\'s last possible restart comes 601.5 s after it first sees the screen');
  assert.equal(G.configRestartBudgetMs(), budget);
  const retryMs = hiveRetryMs();
  const attempts = bootSubmitAttempts(retryMs);
  // Dwight/Kelly (f4863c7): the margin is part of the pin, so a bound that dropped it fails here.
  assert.ok((attempts - 1) * retryMs >= RS.WATCH_MS + budget + BOOT_SUBMIT_MARGIN_MS,
    `${attempts} tries x ${retryMs} ms must outlast the watch + the budget + the margin (${RS.WATCH_MS + budget + BOOT_SUBMIT_MARGIN_MS} ms)`);
  assert.ok((attempts - 1) * retryMs <= 15 * 60_000, 'still bounded: about 12 minutes, not forever');
});

test('t593d: a config that stays bad until the restarter\'s LAST check still gets god\'s prompt typed, once (the real restarter, a fake clock)', async () => {
  let time = 0; let timers = [];
  const setTimer = (fn, ms) => { const h = { at: time + ms, fn }; timers.push(h); return h; };
  const clearTimer = (h) => { timers = timers.filter((x) => x !== h); };
  const advance = (ms) => {
    const end = time + ms;
    for (;;) {
      const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((x) => x !== due); time = due.at; due.fn();
    }
    time = end;
  };
  let config = new Uint8Array(0); // the sandbox's 0-byte placeholder
  let restarted = 0; let ended = 0; const logs = [];
  const rs = new RS.ConfigErrorRestarter({
    id: 'pty-god', configPath: '/fake/.claude/.config.json',
    readConfig: () => config,
    killProc: () => {}, restart: () => { restarted++; }, clearScreen: () => {}, notice: () => {},
    log: (e) => logs.push(e), end: () => { ended++; },
    now: () => time, setTimer, clearTimer
  });
  rs.onData('Configuration error\r\n❯ 1. Exit and fix manually (default)\r\n  2. Reset with default configuration\r\n');
  assert.equal(rs.currentState, 'waiting', 'the restarter saw the screen and is waiting for the file');

  // The file only becomes valid in the last second before the restarter's final check.
  const lastCheckAt = RS.GIVE_UP_MS; // t-593e: its last check (then one 500 ms confirmation)
  const typed = [];
  const submit = async (p) => {
    if (ended) throw new Error('pty gone');
    if (!restarted) return { outcome: 'blocked', typed: false }; // the dialog is still on screen
    typed.push(p.text);
    return { outcome: 'unverified' };
  };
  const retryMs = hiveRetryMs();
  const sleep = async (ms) => {
    if (time + ms >= lastCheckAt - 1_000) config = null;
    advance(ms);
  };
  await submitBootPrompts([{ text: '/remote-control Michael' }], submit,
    { attempts: bootSubmitAttempts(retryMs), retryMs, sleep, cancelled: () => false });

  const retry = logs.find((e) => e.kind === 'agent-spawn-config-retry');
  assert.ok(retry && retry.waitedMs >= RS.GIVE_UP_MS - 5_000 && retry.waitedMs <= G.configRestartBudgetMs(),
    `the restart came in the restarter's last seconds: ${retry && retry.waitedMs} ms`);
  assert.equal(ended, 0);
  assert.deepEqual(typed, ['/remote-control Michael'], 'the prompt landed after that late restart, exactly once');
});

test('t593d wiring: the god boot chain takes its tries from bootSubmitAttempts(GOD_BOOT_RETRY_MS), not a hand-picked number', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /const GOD_BOOT_SUBMIT_ATTEMPTS = bootSubmitAttempts\(GOD_BOOT_RETRY_MS\);/);
  assert.match(hive, /attempts: GOD_BOOT_SUBMIT_ATTEMPTS,\s*retryMs: GOD_BOOT_RETRY_MS,/);
});

test('t593b: the dialog on screen at boot -> NOTHING is typed; once it clears, each prompt is typed EXACTLY ONCE, in order', async () => {
  const prompts = [{ text: '/remote-control Michael', settleMs: 1500 }, { text: 'SEED' }, { text: 'ORIENT' }];
  let dialogUp = true;             // Claude Code's "Configuration error" is on screen
  const typed = [];                // what actually reached the pty (a submit that was NOT blocked)
  const submit = async (p) => {
    if (dialogUp) return { outcome: 'blocked', typed: false }; // the blocker refuses it, nothing typed
    typed.push(p.text);
    return { outcome: p.text.startsWith('/') ? 'unverified' : 'submitted' };
  };
  // The restarter clears the dialog after a couple of retry waits.
  let waits = 0;
  const sleep = async () => { if (++waits >= 2) dialogUp = false; };

  await submitBootPrompts(prompts, submit, opts({ sleep }));

  assert.deepEqual(typed, ['/remote-control Michael', 'SEED', 'ORIENT'], 'each prompt typed once, in order, after the dialog cleared');
});

test('t593b: with no dialog, every prompt goes straight in, once, in order (no behaviour change)', async () => {
  const typed = [];
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async (p) => { typed.push(p.text); return { outcome: 'submitted' }; },
    opts()
  );
  assert.deepEqual(typed, ['A', 'B']);
});

test('t593b: a prompt refused with text ALREADY typed (typed:true) is NOT retried — no duplicate', async () => {
  let calls = 0;
  await submitBootPrompts(
    [{ text: 'A' }],
    async () => { calls++; return { outcome: 'blocked', typed: true }; },
    opts()
  );
  assert.equal(calls, 1, 'blocked-with-typed is left as-is, never re-sent (retyping would duplicate)');
});

test('t593b: any non-blocked outcome (submitted / unverified / unsubmitted) moves on immediately', async () => {
  for (const outcome of ['submitted', 'unverified', 'unsubmitted']) {
    let calls = 0;
    await submitBootPrompts([{ text: 'A' }], async () => { calls++; return { outcome }; }, opts());
    assert.equal(calls, 1, `${outcome}: submitted once, not retried`);
  }
});

test('t593b: it is BOUNDED — a permanently-blocked prompt gives up after `attempts`, does not block the rest, and never spins', async () => {
  const calls = { A: 0, B: 0 };
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async (p) => { calls[p.text]++; return { outcome: 'blocked', typed: false }; },
    opts({ attempts: 4 })
  );
  assert.equal(calls.A, 4, 'A tried exactly `attempts` times, then given up');
  assert.equal(calls.B, 4, 'B still gets its own bounded run — one stuck prompt does not starve the next');
});

test('t593b: cancelled() (teardown) stops the sequence immediately', async () => {
  let calls = 0;
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async () => { calls++; return { outcome: 'blocked', typed: false }; },
    opts({ cancelled: () => true })
  );
  assert.equal(calls, 0, 'nothing is submitted once cancelled');
});

test('t593b: a submit that throws (the restarter gave up and the pty died) propagates out, ending the sequence', async () => {
  await assert.rejects(
    submitBootPrompts([{ text: 'A' }, { text: 'B' }], async () => { throw new Error('no pty'); }, opts()),
    /no pty/
  );
});

test('t593b wiring: the god boot chain builds the ordered prompt list and drives it through submitBootPrompts', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  // /remote-control always; the seed and orientation only on a FRESH (non-resumed) god.
  assert.match(hive, /if \(remoteCommand\) bootPrompts\.push\(\{ text: remoteCommand, settleMs: REMOTE_CONTROL_SETTLE_MS \}\);/);
  assert.match(hive, /if \(!resumedGod\) \{\s*if \(res\.seedPrompt\) bootPrompts\.push\(\{ text: res\.seedPrompt \}\);\s*bootPrompts\.push\(\{ text: INITIAL_GOD_PROMPT \}\);/);
  assert.match(hive, /await submitBootPrompts\(\s*bootPrompts,\s*async \(p\) => \{/);
  // t-593f: the boot prompts are VERIFIED (GOD_ID), so a non-slash prompt whose Enter is
  // absorbed is retried rather than reported a blind 'unverified'.
  assert.match(hive, /submitToPty\(GOD_PTY, p\.text, godProvider, p\.settleMs, GOD_ID\)/);
  // t-593f: a boot prompt not confirmed submitted is held as an automation DRAFT (never a
  // time-expiring pending), so the drain can't glue a nudge onto the line it still occupies.
  assert.match(hive, /if \(r\.outcome !== 'submitted'\) markAutomationDraft\(GOD_PTY\);/);
  assert.match(hive, /cancelled: \(\) => cancelled/);
  // The old fire-and-forget awaits that ignored the 'blocked' outcome are gone.
  assert.doesNotMatch(hive, /await submitToPty\(GOD_PTY, INITIAL_GOD_PROMPT, godProvider\)/);
});

// ── t-593f: a config-error restart must not leave god's boot prompt corruptible ──
// The incident (fork #58): dialog up -> config-error restart -> the boot chain re-sends
// /remote-control, whose Enter the just-restarted claude absorbs (returned 'unverified',
// a slash command is never hook-verified) -> then the queue drain typed an inbox nudge
// onto the SAME line, because the boot prompt was only a time-expiring PENDING. The fix
// holds it as an automation DRAFT (never time-expires), so the drain can't glue onto it.

test('t-593f: the boot chain holds an unverified /remote-control as a DRAFT, so a queued nudge is NOT glued onto it', async () => {
  const god = { automationDraft: false };            // god's pty automation state
  // the boot submit callback the drain uses now: a slash command comes back 'unverified'
  // (its Enter may have been absorbed by the just-restarted claude), and anything not
  // 'submitted' is held as a draft.
  const submit = async () => { const r = { outcome: 'unverified' }; if (r.outcome !== 'submitted') AD.markDraft(god); return r; };
  await submitBootPrompts([{ text: '/remote-control Michael' }], submit, opts());
  assert.equal(god.automationDraft, true, 'the boot prompt is held as a draft, not left free');

  // The drain gate: it may type the inbox nudge only when NOTHING is held. A DRAFT holds
  // it regardless of how long the just-restarted screen stays unreadable (unlike pending).
  const gateOpen = () => !god.automationDraft;
  assert.equal(gateOpen(), false, 'the nudge is HELD while the draft is unsettled — never glued onto /remote-control');

  // A UserPromptSubmit hook (the agent took a turn) settles the draft; the gate opens.
  AD.settleDraft(god);
  assert.equal(gateOpen(), true, 'once /remote-control is settled, the nudge can flow');
});

test('t-593f: with no hook, a readable-empty box settles the boot draft (the restart cleared the screen and /remote-control was taken)', () => {
  const god = { automationDraft: false, automationPending: { tail: 'x', at: 0 } };
  AD.markDraft(god);
  // our tail has left a READABLE box -> the text was taken; the screen-settle (t-591b) clears it.
  AD.settleDraftIfScreenTookIt(god, 'a readable empty prompt', false);
  assert.equal(god.automationDraft, false, 'the readable-empty screen settles the boot draft');
  // an UNREADABLE box (the claude still booting) does NOT settle it — no premature open.
  const g2 = { automationDraft: false };
  AD.markDraft(g2);
  AD.settleDraftIfScreenTookIt(g2, null, false);
  assert.equal(g2.automationDraft, true, 'an unreadable booting screen keeps the draft held');
});
