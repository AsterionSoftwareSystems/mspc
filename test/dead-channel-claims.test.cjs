'use strict';

/**
 * COMMENTS THAT DESCRIBE A SENDER THAT IS NOT THERE.
 *
 * The pattern has now bitten three times: upstream replaces a producer, the
 * consumer and its comment stay, and the comment keeps announcing the producer
 * in the present tense. It is worse than no comment, because it is evidence —
 * t-404 spent an afternoon following one of these to a channel nothing emits.
 *
 * Two claims are pinned here, both measured rather than read:
 *   1. 'hive:enqueueToAgent' has NO emitter. The comments now say so; if someone
 *      adds one, this goes red and the comments must change back.
 *   2. The Stop boundary returns `{}` — no {decision:'block'} continuation. The
 *      codex preset promised "Stop→drain works natively, exactly like Claude",
 *      and the continuation it named was removed on purpose (it bypassed
 *      terminal-draft/HITL safety and could spend credits mid-answer).
 *
 * WHAT THIS DOES NOT PROVE: that the terminal-handoff path WORKS end to end.
 * That an emitter exists is checked; that its payload reaches a REPL needs the
 * app. The claim under test is only about which channels have senders.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// electron is imported for `Notification`; hooks.ts is otherwise plain Node.
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [],
  exports: { Notification: class { constructor() {} show() {} static isSupported() { return false; } } }
};

const loadTs = require('./load-ts.cjs');
const { HookServer } = loadTs('src/main/hooks.ts');

/** Every .ts/.tsx under src/, comments stripped — a name in prose is not a use. */
function sources() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const raw = fs.readFileSync(path.join(root, rel), 'utf8');
        out.push([rel, raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')]);
      }
    }
  })('src');
  return out;
}

/** Files that SEND on an IPC channel.
 *
 *  The shapes main actually uses are `emit?.('ch', …)`, `getWebContents()?.send('ch', …)`
 *  and `sendTo?.()?.send('ch', …)` — the optional-call `?.(` is why a naive
 *  /send\('ch'/ finds nothing. Getting this wrong is not hypothetical: t-403
 *  reported 21 false "listened but never emitted" findings from exactly that
 *  regex, which is why the positive control below is not optional. */
const sendersOf = (channel) => sources()
  .filter(([, code]) => new RegExp(`(send|emit)\\s*(<[^>]*>)?\\s*\\??\\.?\\(\\s*['"\`]${channel}['"\`]`).test(code))
  .map(([rel]) => rel);

test("'hive:enqueueToAgent' has no sender — the comments now say so, and this keeps them honest", () => {
  // POSITIVE CONTROL FIRST. If the detector cannot find a sender that exists, a
  // clean "no senders" result means nothing at all. 'hive:terminalHandoff' is the
  // channel that REPLACED this one, and main really does emit it.
  const live = sendersOf('hive:terminalHandoff');
  assert.ok(live.length > 0,
    'the detector found no sender for a channel that HAS one — it cannot be trusted for the next assertion');
  assert.ok(live.some((f) => f.startsWith('src/main/')), `the live emitter must be in main (found: ${live.join(', ')})`);

  assert.deepEqual(sendersOf('hive:enqueueToAgent'), [],
    'something now emits hive:enqueueToAgent — the comments calling it a dead receiver are wrong again');
});

test('the dead receiver itself is KEPT — this is about the comment, not a deletion', () => {
  // t-395: inherited surface upstream still carries, costing nothing. Deleting it
  // would be a second, separate decision that nobody took.
  const preload = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  assert.match(preload, /ipcRenderer\.on\('hive:enqueueToAgent'/, 'the receiver was removed rather than corrected');
  assert.match(preload, /onHiveEnqueue:/, 'and so was the API it is exposed under');
});

/** Call sites of a name, comments stripped, excluding its own definition line. */
/** Like sources(), but with comments INTACT: the t-684 pin reads prose, not code. */
function sourcesRaw() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push([rel, fs.readFileSync(path.join(root, rel), 'utf8')]);
    }
  })('src');
  return out;
}

function callersOf(name) {
  const re = new RegExp(`\\b${name}\\s*\\(`);
  const decl = new RegExp(`(function|private|public|async)\\s+${name}\\s*\\(|\\b${name}\\s*\\([^)]*\\)\\s*:`);
  const out = [];
  for (const [rel, code] of sources()) {
    code.split('\n').forEach((line, i) => {
      if (re.test(line) && !decl.test(line)) out.push(`${rel}:${i + 1}`);
    });
  }
  return out;
}

test('drainForStop has NO callers — the whole Stop→drain family of claims rests on this', () => {
  // Four preset comments described a "Stop→drain" in the present tense: codex,
  // antigravity, opencode and crush. They are all false for ONE reason, and this
  // is it — the function that would return the continuation is never called, by
  // anyone, on any bridge. Pinned so that re-wiring it forces those comments to
  // change back rather than leaving four new lies.
  //
  // POSITIVE CONTROL FIRST: an absence is only a measurement if the counter can
  // find a presence. installCodexHooks is the neighbour with a real caller.
  const live = callersOf('installCodexHooks');
  assert.ok(live.length > 0,
    'the caller counter found none for a method that HAS one — it is measuring its own blindness');

  assert.deepEqual(callersOf('drainForStop'), [],
    'drainForStop is wired again — the preset comments saying Stop→drain is gone must change with it');
});

test('t-684: every prose reference that cites drainForStop BY LINE points at the real line', () => {
  // The defect this replaces, found by measuring instead of trusting: four comments cited
  // `hive.ts:1118` (x3) and `hive.ts:1330` (x1) for a function that was at 1804. A line number
  // in prose is a fact about the TREE, so every edit above it invalidates it SILENTLY - nothing
  // read those numbers, so nothing could notice. They did not drift by neglect either: this very
  // card re-staled all four inside its own commit, by adding eleven docstring lines ABOVE the
  // definition and moving it 1804 -> 1812. Corrected numbers are not a fix; a number nothing
  // checks rots again on the next edit. This is the check.
  const hive = fs.readFileSync(path.join(root, 'src/main/hive.ts'), 'utf8').split('\n');
  const cited = [];
  for (const [rel, code] of sourcesRaw()) {
    for (const m of code.matchAll(/\bdrainForStop\b[^\n]*?\bhive\.ts:(\d+)/g)) cited.push([rel, Number(m[1])]);
  }
  // POSITIVE CONTROL: an all-pass is only a measurement if the scan found citations at all.
  assert.ok(cited.length >= 4,
    `the scanner found ${cited.length} line citations of drainForStop; it used to find 4, so it is measuring its own blindness`);
  for (const [rel, line] of cited) {
    assert.match(hive[line - 1] || '', /drainForStop\s*\(/,
      `${rel} cites hive.ts:${line} for drainForStop, but that line is: ${JSON.stringify(hive[line - 1] || '<past end of file>')}`);
  }
});

/** A HookServer wired with the smallest collaborators its own constructor
 *  documents as "optional so tests can omit it" — plus the few methods the
 *  dispatch calls unconditionally, learned by running it. */
const collaborators = () => ({
  hive: {
    recordSession: () => {}, lastSession: () => undefined, appendLog: () => {},
    noteHookSeen: () => {}, isGod: () => false, standingGoal: () => null,
    clearDegraded: () => {} // t-392d: a readable hook event clears the agent's degraded notice
  },
  // `deny: true` on every tool: this is the CONTROL, not the subject. It gives
  // the dispatch one event it must answer with content.
  control: {
    toolDecision: () => ({ deny: true, reason: 'paused by the operator' }),
    takeSteer: () => null, shouldHalt: () => false, noteHalted: () => {}
  }
});

const dispatch = (payload) => {
  const { hive, control } = collaborators();
  return new HookServer(hive, () => null, () => ({}), control).handle({
    cwd: '/tmp', session_id: 's1', agent_id: 'jim-1', tool_name: 'Bash', tool_input: {}, ...payload
  });
};

test('the control: `{}` is an ANSWER here, not the shape everything returns', () => {
  // WITHOUT THIS THE NEXT TEST IS A DECORATIVE GREEN, and that is measured, not
  // imagined: with a thinner set of stubs EVERY event came back `{}` — Stop,
  // SessionStart, PreToolUse and a nonsense event alike — so an assertion that
  // "Stop returns {}" would have passed against a build with no Stop arm at all.
  // The HITL gate is the discriminator: same server, same stubs, one event that
  // must answer with content.
  const denied = dispatch({ hook_event_name: 'PreToolUse' });
  assert.equal(denied?.hookSpecificOutput?.permissionDecision, 'deny',
    'the dispatch answers every event with {} — it cannot tell the Stop arm from a fallthrough');
});

test('the Stop boundary returns no continuation — "Stop→drain" is not what this tree does', () => {
  // The codex preset promised a Stop hook returning {decision:'block',reason} to
  // continue with unread mail, "exactly like Claude". That continuation was
  // removed on purpose: it bypassed terminal-draft/HITL safety and could spend
  // credits while a user was mid-answer. The comment outlived the mechanism.
  for (const payload of [
    { hook_event_name: 'Stop' },
    { hook_event_name: 'Stop', stop_hook_active: true },
    { hook_event_name: 'SubagentStop' }
  ]) {
    const out = dispatch(payload);
    assert.equal(typeof out, 'object', `${payload.hook_event_name} must still answer the shim`);
    assert.deepEqual(out, {},
      `${payload.hook_event_name} returned ${JSON.stringify(out)} — the removed continuation is back, `
      + 'and the preset comments that say it is gone have to change with it');
  }
});
