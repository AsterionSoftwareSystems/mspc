'use strict';

/**
 * t-593 (stage 1) — claude's "Configuration error" screen: recognise it, and never start
 * a claude while its config file is a sandbox placeholder.
 *
 * While a Claude Code Bash command runs in its sandbox, ~/.claude/.config.json sits on
 * the host as a 0-byte read-only placeholder. A claude that starts then stops at
 * "Configuration error — 1. Exit / 2. Reset", and an automated Enter picks Exit.
 *
 * What these tests hold (stage 1):
 *   - the screen is recognised as a pure function — through escapes, split chunks and
 *     words placed without spaces — and ordinary text is not; the watch answers only
 *     while armed;
 *   - the config file is classified absent / valid / invalid (a placeholder is invalid);
 *   - before every claude spawn the app waits 3 s, 10 s, 30 s… until the file is absent
 *     or valid (index.ts), and only ever READS it.
 * Stage 2 (after t-591b's submit helper lands) plugs the detection in as a blocker in
 * that helper — the Enter is not touched here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');
const G = loadTs('src/shared/claudeConfigGuard.ts');
const { gateClaudeConfig } = loadTs('src/main/claudeConfigGate.ts');

// Oscar's real screen (t-593 report), with the kind of escapes a TUI prints; "Configuration
// error" placed with a cursor move instead of a space.
const SCREEN = '\x1b[?25l\x1b[2J\x1b[H\x1b[31mClaude configuration file at ~/.claude/.config.json is corrupted: JSON Parse error: Unexpected EOF\x1b[0m\r\n\r\n'
  + '\x1b[1mConfiguration\x1b[1Cerror\x1b[22m\r\n\x1b[36m❯\x1b[39m 1. Exit and fix manually (default)\r\n  2. Reset with default configuration\r\n';

test('t593: the screen is recognised through escapes, split chunks and missing spaces — ordinary text is not', () => {
  assert.equal(G.showsConfigErrorScreen(G.stripTerminal(SCREEN)), true);
  const w = new G.ConfigScreenWatch();
  assert.equal(w.feed(SCREEN.slice(0, 40)), false, 'half a line is not the screen');
  assert.equal(w.feed(SCREEN.slice(40)), true, 'the rest of it is');
  for (const benign of ['Welcome to Claude Code', 'no configuration errors found', 'Configuration error', 'The config file is corrupted? Not here.']) {
    assert.equal(G.showsConfigErrorScreen(benign), false, `must not match: ${benign}`);
  }
  assert.equal(G.showsConfigErrorScreen('Configuration error\n 1. Exit and fix manually'), true);
  assert.equal(G.showsConfigErrorScreen('Claude configuration file at /x/.config.json is corrupted'), true);
});

test('t593: the watch only answers while armed — disarmed, even the real screen is ignored', () => {
  const w = new G.ConfigScreenWatch();
  w.disarm();
  assert.equal(w.feed(SCREEN), false);
  w.rearm();
  assert.equal(w.feed(SCREEN), true);
});

test('t593: the config file is absent, valid or invalid (a 0-byte placeholder is invalid); it is polled every second (t-593e)', () => {
  assert.equal(G.classifyClaudeConfig(null), 'absent');
  assert.equal(G.classifyClaudeConfig(new Uint8Array(0)), 'invalid');
  assert.equal(G.classifyClaudeConfig(''), 'invalid');
  assert.equal(G.classifyClaudeConfig('{'), 'invalid');
  assert.equal(G.classifyClaudeConfig(Buffer.from('{"numStartups":3}')), 'valid');
  assert.equal(G.configAllowsStart('absent') && G.configAllowsStart('valid') && !G.configAllowsStart('invalid'), true);
  assert.deepEqual([G.CONFIG_POLL_MS, G.CONFIG_CONFIRM_MS, G.CONFIG_GATE_MAX_WAIT_MS, G.CONFIG_RESTART_GIVE_UP_MS], [1_000, 500, 300_000, 600_000]);
  assert.equal(G.configRestartBudgetMs(), 601_500, 'the restarter\'s last possible restart: 10 min + one more poll + one confirming read');
  assert.equal(G.retryDelay, undefined, 'the 3/10/30 s back-off is gone (t-593e)');
});

test('t593: the file claude reads — the agent\'s CLAUDE_CONFIG_DIR, then the app\'s, then ~/.claude', () => {
  assert.equal(G.claudeConfigFilePath({ CLAUDE_CONFIG_DIR: '/p/acct' }, { CLAUDE_CONFIG_DIR: '/app' }, '/h'), '/p/acct/.config.json');
  assert.equal(G.claudeConfigFilePath({}, { CLAUDE_CONFIG_DIR: '/app/' }, '/h'), '/app/.config.json');
  assert.equal(G.claudeConfigFilePath(undefined, {}, '/home/u/'), '/home/u/.claude/.config.json');
});

// t-2133 (P2, Kelly's review): round 3's fix deletes CLAUDE_CONFIG_DIR from a default-account
// spawn's own env entirely (no longer even '') and strips it from the CHILD's inherited layer
// (ptyEnv.ts's `unset`) -- but this guard reads process.env (the APP's own env), never the
// child's. Without `unset` here too, "the agent never touched this at all" (fall through to
// appEnv) and "the agent explicitly wants the default" became indistinguishable again, so an
// app launched with an inherited CLAUDE_CONFIG_DIR made the guard watch THAT dir's config file
// while the CLI it is guarding runs with no CLAUDE_CONFIG_DIR at all.
test('t-2133 (P2): `unset` forces the default dir, even when the app itself has an inherited CLAUDE_CONFIG_DIR and the agent\'s own env is silent', () => {
  assert.equal(
    G.claudeConfigFilePath({}, { CLAUDE_CONFIG_DIR: '/inherited/.claude-alt' }, '/h', ['CLAUDE_CONFIG_DIR']),
    '/h/.claude/.config.json'
  );
  assert.equal(
    G.claudeConfigFilePath(undefined, { CLAUDE_CONFIG_DIR: '/inherited/.claude-alt' }, '/h', ['CLAUDE_CONFIG_DIR']),
    '/h/.claude/.config.json'
  );
});

test('t-2133 (P2): `unset` naming a DIFFERENT key leaves this function\'s own precedence untouched', () => {
  assert.equal(
    G.claudeConfigFilePath({}, { CLAUDE_CONFIG_DIR: '/inherited/.claude-alt' }, '/h', ['SOME_OTHER_VAR']),
    '/inherited/.claude-alt/.config.json'
  );
});

test('t-2133 (P2): a real profile\'s CLAUDE_CONFIG_DIR in agentEnv still wins over `unset` (unset is never passed for a profile spawn, but if it somehow were, presence in agentEnv must win)', () => {
  assert.equal(
    G.claudeConfigFilePath({ CLAUDE_CONFIG_DIR: '/p/acct' }, { CLAUDE_CONFIG_DIR: '/app' }, '/h', ['CLAUDE_CONFIG_DIR']),
    '/p/acct/.config.json'
  );
});

test('CONTROL (t-2133 P2, the exact bug Kelly found): without `unset`, a default-account spawn with no CLAUDE_CONFIG_DIR in its own env falls through to the app\'s stale inherited one', () => {
  assert.equal(
    G.claudeConfigFilePath({}, { CLAUDE_CONFIG_DIR: '/inherited/.claude-alt' }, '/h'),
    '/inherited/.claude-alt/.config.json',
    'proves the tests above actually depend on `unset`, not on some other existing rule'
  );
});

test('t-2133 (P2): the real call site passes opts.unsetEnv through to claudeConfigFilePath', () => {
  assert.match(
    read('src/main/index.ts'),
    /const configPath = claudeConfigFilePath\(opts\.env, process\.env, homedir\(\), opts\.unsetEnv\);/
  );
});

test('t-2116 (D1, Jim\'s review): the agent\'s own CLAUDE_CONFIG_DIR="" (F1\'s explicit-default/no-profile value) wins by PRESENCE, never falls through to the app\'s inherited one', () => {
  // The exact bug: an agent resolved to the explicit-default/no-profile case (F1) carries
  // CLAUDE_CONFIG_DIR: '' in its own env — falsy, so the OLD `||` chain fell through to
  // appEnv's inherited value (a Windows `setx`, here standing for cuenta-2's dir) and the
  // guard would watch the WRONG account's config file while the CLI itself runs on the
  // default. The agent named the key at all, even as '', so it must win.
  assert.equal(
    G.claudeConfigFilePath({ CLAUDE_CONFIG_DIR: '' }, { CLAUDE_CONFIG_DIR: '/inherited/.claude-alt' }, '/h'),
    '/h/.claude/.config.json'
  );
});

const kinds = (logs) => logs.map((e) => e.kind);

test('t593e: before a claude spawn the file is read twice, 500 ms apart — absent or valid both times → start, nothing logged', async () => {
  let t = 0; const slept = []; const logs = [];
  const sleep = async (ms) => { slept.push(ms); t += ms; };
  const r0 = await gateClaudeConfig('/fake/.config.json', { readConfig: () => null, log: (e) => logs.push(e), sleep, now: () => t });
  assert.deepEqual([r0.state, r0.waitedMs, slept, logs.length], ['absent', 500, [500], 0]);
  slept.length = 0;
  const rv = await gateClaudeConfig('/fake/.config.json', { readConfig: () => Buffer.from('{}'), log: (e) => logs.push(e), sleep, now: () => t });
  assert.deepEqual([rv.state, slept, logs.length], ['valid', [500], 0], 'a valid file: the same two reads, nothing logged');
});

test('t593e: a placeholder → the file is re-read EVERY SECOND (not 3/10/30 s) until it is absent, confirmed 500 ms later', async () => {
  let t = 0; const slept = []; const logs = [];
  const sleep = async (ms) => { slept.push(ms); t += ms; };
  let n = 0;
  const r1 = await gateClaudeConfig('/fake/.config.json', {
    readConfig: () => (n++ < 3 ? new Uint8Array(0) : null), log: (e) => logs.push(e), sleep, now: () => t
  });
  assert.equal(r1.state, 'absent', 'the sandboxed command finished: the placeholder is gone');
  assert.deepEqual(slept, [1000, 1000, 1000, 500], 'three one-second polls, then the confirming read');
  assert.equal(r1.waitedMs, 3500);
  assert.deepEqual(kinds(logs), ['agent-spawn-config-wait', 'agent-spawn-config-ready']);
  assert.equal(logs[0].config, 'invalid');
});

test('t593e: a placeholder that appears between the two reads spoils the start — the gate keeps polling instead of spawning into it', async () => {
  let t = 0; const slept = []; const logs = [];
  const sleep = async (ms) => { slept.push(ms); t += ms; };
  const seq = [null, new Uint8Array(0), new Uint8Array(0), null, null]; let i = 0;
  const r = await gateClaudeConfig('/fake/.config.json', { readConfig: () => seq[Math.min(i++, seq.length - 1)], log: (e) => logs.push(e), sleep, now: () => t });
  assert.equal(r.state, 'absent');
  assert.deepEqual(slept, [500, 1000, 1000, 500], 'confirm (spoiled), poll, poll, confirm');
  assert.deepEqual(kinds(logs), ['agent-spawn-config-wait', 'agent-spawn-config-ready']);
  assert.equal(logs[0].config, 'invalid', 'the wait names what spoiled it');
});

test('t593: past its cap the gate returns anyway and says so; an unreadable file counts as not ready', async () => {
  let t = 0; const logs = [];
  const r = await gateClaudeConfig('/fake/.config.json', {
    readConfig: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    log: (e) => logs.push(e), sleep: async (ms) => { t += ms; }, now: () => t, maxWaitMs: 60_000
  });
  assert.equal(r.state, 'invalid');
  assert.ok(r.waitedMs >= 60_000);
  assert.deepEqual(kinds(logs), ['agent-spawn-config-wait', 'agent-spawn-config-wait-timeout']);
});

test('t593: index.ts waits for the file before every claude spawn (not an installer PTY), logging to the hive', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /import \{ gateClaudeConfig \} from '\.\/claudeConfigGate';/);
  assert.match(index, /if \(provider === 'claude' && typeof opts\.shellScript !== 'string'\) \{\n(\s*\/\/.*\n)*\s*const configPath = claudeConfigFilePath\(opts\.env, process\.env, homedir\(\), opts\.unsetEnv\);/);
  assert.match(index, /await gateClaudeConfig\(configPath, \{ readConfig, log: \(e\) => \{ try \{ hive\.appendLog\(\{ \.\.\.e, ptyId: opts\.id \}\); \}/);
  const gateAt = index.indexOf('await gateClaudeConfig(configPath');
  const spawnAt = index.indexOf('const res = ptyManager.spawn(opts, owner);');
  assert.ok(gateAt > 0 && gateAt < spawnAt && spawnAt - gateAt < 400, 'the wait sits right before the spawn');
});

test('t593: nothing in the gate or the detection can change the config file — it is only ever read', () => {
  for (const f of ['src/shared/claudeConfigGuard.ts', 'src/main/claudeConfigGate.ts']) {
    const src = read(f);
    for (const w of ['writeFileSync', 'unlinkSync', 'rmSync', 'renameSync', 'chmodSync', 'appendFileSync', 'openSync', 'writeFile(', 'unlink(']) {
      assert.ok(!src.includes(w), `${f} uses ${w}`);
    }
  }
});

// ─── stage 2: the blocker in t-591b's one submit helper, and the restart ───────
// hiddenClaude.ts imports node-pty, whose native binary is built for Electron, not this
// node: a stub whose spawn hands out a fake claude (nothing real is ever started).
let fakeClaude = null;
require.cache[require.resolve('node-pty')] = { id: 'node-pty', filename: require.resolve('node-pty'), loaded: true,
  exports: { spawn() {
    const f = { writes: [], killed: 0, dataCb: null, exitCb: null, pid: undefined };
    f.onData = (cb) => { f.dataCb = cb; }; f.onExit = (cb) => { f.exitCb = cb; };
    f.write = (d) => { f.writes.push(d); }; f.kill = () => { f.killed++; };
    fakeClaude = f; return f;
  } } };
const SV = loadTs('src/shared/submitVerify.ts');
const RS = loadTs('src/main/configErrorRestart.ts');

test('t593 s2: the blocker stops every automated submit on the dialog — nothing typed, no Enter — and its reason says "config error"', async () => {
  assert.equal(G.configErrorBlocker(SCREEN), G.CONFIG_ERROR_REASON);
  assert.match(G.CONFIG_ERROR_REASON, /^config error: /);
  assert.equal(G.configErrorBlocker('> '), null);
  assert.ok(SV.SUBMIT_BLOCKERS.includes(G.configErrorBlocker), 'registered in the one shared list');
  const writes = [];
  const r = await SV.typeAndSubmit({ write: (d) => { writes.push(d); return { ok: true }; }, sleep: async () => {}, screen: () => SV.screenText(SCREEN) }, 'hello');
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.typed, false);
  assert.deepEqual(writes, [], 'nothing typed onto the dialog, no Enter');
});

test('t593 s2: the dialog quoted higher up — then 2000+ characters of other output — does not block (an agent quoting it while working)', () => {
  assert.equal(G.configErrorBlocker(SCREEN + '\n' + 'the agent kept working. '.repeat(100)), null);
});

test('t593 s2: a hidden claude (reflect/condense) that shows the dialog fails as "config error" — never "timed out" — and gets no input', async () => {
  const { runHiddenClaude } = loadTs('src/main/hiddenClaude.ts');
  const p = runHiddenClaude('summarise', { model: 'm', cwd: os.tmpdir(), bootCapMs: 50, timeoutMs: 120_000 });
  fakeClaude.dataCb(SCREEN);
  const r = await p;
  assert.equal(r.ok, false);
  assert.match(r.error, /config error/);
  assert.doesNotMatch(r.error, /timed out/);
  assert.deepEqual(fakeClaude.writes, [], 'the prompt and its Enter were never typed');
});

function fakeClock() {
  let time = 1_000; let timers = [];
  return {
    now: () => time,
    set: (fn, ms) => { const h = { at: time + ms, fn }; timers.push(h); return h; },
    clear: (h) => { timers = timers.filter((x) => x !== h); },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due); time = due.at; due.fn();
      }
      time = end;
    }
  };
}
function restarterWorld(config = new Uint8Array(0)) {
  const clock = fakeClock();
  const calls = { order: [], logs: [], notices: [], ended: 0, endedAt: null };
  const cfg = { value: config };
  const rs = new RS.ConfigErrorRestarter({
    id: 'agent-1', configPath: '/fake/.claude/.config.json',
    readConfig: () => cfg.value,
    killProc: () => calls.order.push('kill'),
    restart: () => calls.order.push('restart'),
    clearScreen: () => calls.order.push('clear'),
    notice: (t) => calls.notices.push(t),
    log: (e) => calls.logs.push(e),
    end: () => { calls.ended++; calls.endedAt = clock.now(); },
    now: clock.now, setTimer: clock.set, clearTimer: clock.clear
  });
  return { rs, calls, clock, cfg };
}

test('t593 s2/t593e: the dialog at start → that claude is killed and logged, the file re-read EVERY SECOND, an OK read confirmed 500 ms later, the screen cleared, and the same command started again', () => {
  const { rs, calls, clock, cfg } = restarterWorld();
  rs.onData(SCREEN);
  assert.deepEqual(calls.order, ['kill']);
  assert.deepEqual(kinds(calls.logs), ['agent-spawn-config-error']);
  assert.match(calls.notices[0], /Not answering it: Enter would pick "Exit"/);
  assert.match(calls.notices[0], /checking every 1s/);
  assert.equal(rs.ownsExit(), true, 'its exit is the restarter\'s: the session stays');
  assert.equal(rs.ownsExit(), false);
  clock.advance(5_000);
  assert.deepEqual(calls.order, ['kill'], 'still a placeholder at each of the first 5 checks');
  cfg.value = null;
  clock.advance(1_000);
  assert.deepEqual(calls.order, ['kill'], 'the check reads absent, but one read never starts claude');
  clock.advance(499);
  assert.deepEqual(calls.order, ['kill']);
  clock.advance(1);
  assert.deepEqual(calls.order, ['kill', 'clear', 'restart'], 'confirmed 500 ms later: the old dialog is cleared BEFORE claude starts again');
  assert.deepEqual(kinds(calls.logs), ['agent-spawn-config-error', 'agent-spawn-config-retry']);
  assert.equal(calls.logs[1].waitedMs, 6_500);
  assert.equal(rs.currentState, 'watching', 'the new claude\'s start is watched too');
});

test('t593e: a placeholder that comes back between the check and its confirmation → no restart; the polling goes on', () => {
  const { rs, calls, clock, cfg } = restarterWorld();
  rs.onData(SCREEN);
  cfg.value = null;
  clock.advance(1_000);
  cfg.value = new Uint8Array(0);
  clock.advance(500);
  assert.deepEqual(calls.order, ['kill'], 'spoiled: not started');
  cfg.value = null;
  clock.advance(1_500);
  assert.deepEqual(calls.order, ['kill', 'clear', 'restart'], 'the next check and its confirmation both OK');
});

test('t593 s2: a healthy start, or a claude already written to, is left alone — and the watch lasts 30 s', () => {
  let w = restarterWorld(null);
  w.rs.onData('Welcome to Claude Code');
  w.rs.noteWrite();
  w.rs.onData(SCREEN); // e.g. an agent reading this very test prints it while working
  assert.deepEqual(w.calls.order, []);
  w = restarterWorld(null);
  w.clock.advance(RS.WATCH_MS + 1);
  w.rs.onData(SCREEN);
  assert.deepEqual(w.calls.order, []);
});

test('t593e: it gives up GIVE_UP_MS (10 min) after the first kill — logged, the session ended, never started again', () => {
  const { rs, calls, clock } = restarterWorld();
  rs.onData(SCREEN);
  clock.advance(RS.GIVE_UP_MS - 1);
  assert.equal(calls.ended, 0, 'still checking just before 10 minutes');
  clock.advance(60 * 60_000);
  assert.deepEqual(calls.order, ['kill']);
  assert.equal(calls.ended, 1);
  const gave = calls.logs.find((e) => e.kind === 'agent-spawn-config-gave-up');
  assert.equal(gave.waitedMs, RS.GIVE_UP_MS);
  assert.equal(gave.attempts, RS.GIVE_UP_MS / 1000, 'one read a second');
});

test('t593e: a claude that meets the screen AGAIN after a restart does not restart the 10-minute clock (the whole thing stays bounded, t-593d)', () => {
  const { rs, calls, clock, cfg } = restarterWorld();
  const t0 = clock.now(); // the fake clock does not start at 0
  rs.onData(SCREEN); // first kill at t0
  clock.advance(299_000); cfg.value = null; clock.advance(1_500); // restarted at ~300.5 s
  assert.deepEqual(calls.order, ['kill', 'clear', 'restart']);
  cfg.value = new Uint8Array(0);
  rs.onData(SCREEN); // the restarted claude hits it again
  clock.advance(60 * 60_000);
  assert.deepEqual(calls.order, ['kill', 'clear', 'restart', 'kill']);
  assert.equal(calls.ended, 1);
  // On the fake clock: the end must come ~600 s after the FIRST kill (t0) — not 600 s
  // after the SECOND one (~900 s after t0), which a reset clock would give.
  const after = calls.endedAt - t0;
  assert.ok(after >= RS.GIVE_UP_MS && after < RS.GIVE_UP_MS + 1_000, `ended ${after} ms after the first kill`);
});

test('t593 s2: the wiring — the blocker ships in SUBMIT_BLOCKERS; pty.ts watches the start, owns the killed exit and clears the tail; index.ts arms every claude spawn', () => {
  // configErrorBlocker ships FIRST (first match wins), ahead of t-591c's menu blocker.
  // t-2109's password blocker sits between the two and must never displace this one from slot 0.
  assert.match(read('src/shared/submitVerify.ts'), /export const SUBMIT_BLOCKERS: SubmitBlocker\[\] = \[configErrorBlocker, PASSWORD_PROMPT_BLOCKER, INTERACTIVE_MENU_BLOCKER\];/);
  const pty = read('src/main/pty.ts');
  assert.match(pty, /session\.restarter\?\.onData\(data\); \/\/ t-593/);
  assert.match(pty, /if \(session\.restarter\?\.ownsExit\(\)\) return;/);
  assert.match(pty, /clearScreen: \(\) => \{ session\.tail = '';/);
  assert.match(pty, /s\.restarter\?\.noteWrite\(\);/);
  assert.equal((pty.match(/this\.sessions\.get\(opts\.id\) !== session \|\| session\.proc !== proc/g) || []).length, 2, 'a replaced process stays silent');
  assert.equal((pty.match(/this\.attachProc\(session, proc, opts\)/g) || []).length, 2, 'the first claude and a restarted one get the same wiring');
  const index = read('src/main/index.ts');
  assert.match(index, /await gateClaudeConfig\(configPath, \{ readConfig, log:[^\n]*\n\s*opts\.watchConfigError = true;\n\s*opts\.configPath = configPath;/);
  assert.match(index, /ptyManager\.setSpawnEventLog\(\(e\) => \{ try \{ hive\.appendLog\(e\); \}/);
});

test('t593 s2: the restarter only ever reads the config file', () => {
  const src = read('src/main/configErrorRestart.ts');
  for (const w of ['writeFileSync', 'unlinkSync', 'rmSync', 'renameSync', 'chmodSync', 'appendFileSync', 'openSync', 'writeFile(', 'unlink(']) {
    assert.ok(!src.includes(w), `configErrorRestart.ts uses ${w}`);
  }
});
