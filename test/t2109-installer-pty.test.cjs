'use strict';

/**
 * t-2109: the onboarding prompt was pasted into the installer's sudo prompt.
 *
 * The incident (0.4.676, a freshly installed ThinkCentre: Ubuntu 26.04, no node, no claude). The
 * engine CLI was missing, so spawnAgentCore ran the install ladder IN the agent's PTY — same PTY
 * id the agent would use — and that script downloaded Node and asked for the sudo password. The
 * renderer called the PTY ready, because readiness meant "it produced output and 400 ms passed"
 * and an installer produces plenty of output. It then pasted god's boot prompt ("You're online as
 * Michael…", bracketed paste, then Enter) into that question. sudo took it as the password three
 * times and the install died: "maximum 3 incorrect authentication attempts".
 *
 * Two independent rules, because neither covers the other:
 *   (a) STRUCTURAL — a PTY running the install ladder's shellScript is never ready for
 *       automation. This is the one that holds BEFORE sudo has printed anything, while the
 *       download scrolls, where there is nothing on screen to recognise.
 *   (b) ON SCREEN — a password prompt is a SUBMIT_BLOCKERS entry, so no automated writer types
 *       into one or sends it an Enter. This is the one that holds when a password prompt appears
 *       in a PTY that IS running an engine (a provider's own installer, an ssh key passphrase, a
 *       polkit prompt) — which (a) cannot see.
 *
 * What runs here: both rules, and the whole typeAndSubmit path for the incident's own screen
 * (the real SUBMIT_BLOCKERS list, not an injected one) asserting that NOTHING is written. What is
 * a SOURCE CHECK and not a behaviour test: the four-file wiring (pty.ts records the flag and
 * list() exposes it, the preload types it, useHive passes it). Those need an Electron main
 * process and a rendered xterm, so this file pins their text and says so rather than implying it
 * proved them. The incident's own log.jsonl is not on this machine.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { terminalReadyToReceive, terminalReadySettleMs } = loadTs('src/shared/providerAutomation.ts');
const {
  scanPasswordPrompt, drawsInputBox, PASSWORD_PROMPT_BLOCKER, PASSWORD_PROMPT_REASON,
  SUBMIT_BLOCKERS, INTERACTIVE_MENU_BLOCKER, typeAndSubmit, screenText
} = loadTs('src/shared/submitVerify.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// The real thing, as a clean Ubuntu prints it while the ladder's node-then-npm rung runs.
const SUDO_SCREEN = [
  '[msp-company] claude is not installed — installing Node 22 first, then the CLI.',
  '+ curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/node.sh',
  '+ sudo -E bash /tmp/node.sh',
  '[sudo] password for neindev8:'
].join('\n');

// A claude TUI waiting for input: the box IS the last thing drawn.
const CLAUDE_SCREEN = [
  '● Done. Anything else?',
  '────────────────────────────────────────',
  '❯ ',
  '  ? for shortcuts'
].join('\n');

// ---------------------------------------------------------------- (a) the structural rule

test('t-2109 (a): a PTY running the install ladder is NEVER ready, whatever the screen did', () => {
  for (const provider of ['claude', 'codex', 'kimi', 'gemini', 'grok', 'antigravity']) {
    assert.equal(terminalReadyToReceive(true, 60_000, provider, true), false, provider);
  }
});

test('t-2109 (a): the installer rule is checked BEFORE antigravity\'s time-only rule', () => {
  // antigravity ignores hasOutput entirely, so a rule placed after its early return would miss it.
  assert.equal(terminalReadyToReceive(undefined, terminalReadySettleMs('antigravity'), 'antigravity', true), false);
  assert.equal(terminalReadyToReceive(undefined, terminalReadySettleMs('antigravity'), 'antigravity'), true);
});

test('t-2109 (a): only an explicit true refuses — undefined (an older main) keeps today\'s behaviour', () => {
  assert.equal(terminalReadyToReceive(true, 1_000, 'claude', undefined), true);
  assert.equal(terminalReadyToReceive(true, 1_000, 'claude', false), true);
  assert.equal(terminalReadyToReceive(true, 1_000, 'claude'), true, 'the 3-argument call sites are unchanged');
  assert.equal(terminalReadyToReceive(false, 1_000, 'claude', false), false, 'the hasOutput rule still applies');
  assert.equal(terminalReadyToReceive(true, 10, 'claude', false), false, 'the settle rule still applies');
});

// ---------------------------------------------------------------- (b) the screen rule

test('t-2109 (b): the incident screen is recognised as a password prompt and blocks', () => {
  const scan = scanPasswordPrompt(SUDO_SCREEN);
  assert.ok(scan, 'the sudo prompt must be found');
  assert.equal(scan.prompt, '[sudo] password for neindev8:');
  assert.equal(scan.inputBoxAfter, false);
  assert.equal(PASSWORD_PROMPT_BLOCKER(SUDO_SCREEN), PASSWORD_PROMPT_REASON);
});

test('t-2109 (b): a LOCALIZED sudo prompt blocks too — the words are translated, the bracket is not', () => {
  for (const line of [
    '[sudo] contraseña para neindev8:',
    '[sudo] Passwort für neindev8:',
    '[sudo] senha para neindev8:',
    '[sudo] mot de passe de neindev8 : '
  ]) assert.equal(PASSWORD_PROMPT_BLOCKER(`+ sudo -E bash /tmp/node.sh\n${line}`), PASSWORD_PROMPT_REASON, line);
});

test('t-2109 (b): the other shapes that must never be typed into', () => {
  const b = (s) => PASSWORD_PROMPT_BLOCKER(s);
  assert.equal(b('Password:'), PASSWORD_PROMPT_REASON, 'a bare password prompt');
  assert.equal(b("Enter passphrase for key '/home/neindev8/.ssh/id_ed25519':"), PASSWORD_PROMPT_REASON);
  assert.equal(b('Contraseña:'), PASSWORD_PROMPT_REASON, 'localized, no [sudo] prefix');
  // Already mid-failure: the only thing more typing can do is spend the rest of the 3 strikes.
  assert.equal(b('Sorry, try again.\nsudo: 2 incorrect password attempts'), PASSWORD_PROMPT_REASON);
  assert.equal(b('sudo: 3 incorrect authentication attempts'), PASSWORD_PROMPT_REASON);
});

test('t-2109 (b): an engine waiting for input is NOT blocked, even with the word on screen', () => {
  assert.equal(PASSWORD_PROMPT_BLOCKER(CLAUDE_SCREEN), null, 'the ordinary claude box');
  assert.equal(PASSWORD_PROMPT_BLOCKER(''), null, 'an empty screen is not evidence');
  assert.equal(PASSWORD_PROMPT_BLOCKER('● I rotated the password:\n' + CLAUDE_SCREEN), null,
    'a conversation line ending in the word, with the input box drawn after it');
  assert.equal(PASSWORD_PROMPT_BLOCKER('your password is in 1Password, not here'), null,
    'the word without the prompt SHAPE: no trailing colon, no [sudo]');
  // The prompt has been answered and the install moved on — a stale match would hold every later
  // delivery to this agent forever, which is why only the tail is read.
  const answered = SUDO_SCREEN + '\n' + [
    'Reading package lists... Done', 'Setting up nodejs (22.20.0-1nodesource1)',
    'added 1 package in 4s', '+ claude --version'
  ].join('\n');
  assert.equal(PASSWORD_PROMPT_BLOCKER(answered), null, 'four lines of progress later it no longer blocks');
});

test('t-2109 (b): a prompt with the engine\'s box BELOW it is answered — deliveries resume', () => {
  // The install→relaunch handoff: the ladder exits, main respawns the real CLI over the SAME pty
  // id, and the engine draws its box while sudo's row is still a line or two up in the rendered
  // buffer. Whether that row survives depends on whether the engine clears the screen, so this
  // pins the RULE rather than a claim about every engine: a password prompt with an input box
  // drawn after it has been answered, and holding deliveries on it would strand the agent that
  // just came up. Without the inputBoxAfter check (mutant n6) this blocks forever.
  const handoff = ['[sudo] password for neindev8:', '\u25cf Welcome back', '\u276f '].join('\n');
  const scan = scanPasswordPrompt(handoff);
  assert.ok(scan, 'the row is still found in the tail');
  assert.equal(scan.inputBoxAfter, true, 'and the engine is what is waiting now');
  assert.equal(PASSWORD_PROMPT_BLOCKER(handoff), null);
});

test('t-2109 (b): a rendered grid pads below the cursor with blank rows; the prompt is still found', () => {
  assert.equal(PASSWORD_PROMPT_BLOCKER(SUDO_SCREEN + '\n\n   \n\n'), PASSWORD_PROMPT_REASON);
});

test('t-2109 (b): a sudo prompt in a language the word list does not carry still blocks', () => {
  // The vocabulary can never be complete — sudo ships dozens of translations. This is the case
  // that proves the `[sudo]` rule is load-bearing and not decoration: nothing else here matches.
  const ru = '[sudo] \u043f\u0430\u0440\u043e\u043b\u044c \u0434\u043b\u044f neindev8:';
  assert.equal(PASSWORD_PROMPT_BLOCKER(`+ sudo -E bash /tmp/node.sh\n${ru}`), PASSWORD_PROMPT_REASON);
  assert.match(String(scanPasswordPrompt(ru).prompt), /^\[sudo\]/);
});

test('t-2109 (b): in the shared list, ahead of the menu blocker — and NOT ahead of t-593\'s', () => {
  const names = SUBMIT_BLOCKERS.map((b) => b.name);
  assert.deepEqual(names, ['configErrorBlocker', 'PASSWORD_PROMPT_BLOCKER', 'INTERACTIVE_MENU_BLOCKER']);
  // The property, not the position: ahead of the menu rule, because first match wins and a sudo
  // screen can carry a stale "Enter to …" footer. Slot 0 stays t-593's by god's requirement; the
  // two can never both match, so taking it would overrule a reviewed decision for no behaviour.
  assert.ok(names.indexOf('PASSWORD_PROMPT_BLOCKER') < names.indexOf('INTERACTIVE_MENU_BLOCKER'));
  assert.equal(names[0], 'configErrorBlocker', 't-593 stage 2 keeps the top slot');
});

test('t-2109 (b): with a menu footer AND a password prompt on screen, the reason is the PASSWORD one', () => {
  // Not a position pin: first match wins, so the order decides what the refusal is ATTRIBUTED to.
  // A password refusal logged as "an interactive menu is open" is the one misattribution that
  // would send the next person reading log.jsonl to the wrong failure entirely.
  const both = 'Enter to confirm \u00b7 Esc to cancel\n[sudo] password for neindev8:';
  let reason = null;
  for (const blocker of SUBMIT_BLOCKERS) { reason = blocker(both); if (reason) break; }
  assert.equal(reason, PASSWORD_PROMPT_REASON);
  assert.match(String(INTERACTIVE_MENU_BLOCKER(both)), /interactive menu is open/,
    'the menu blocker does match it too — which is exactly why the order is asserted');
});

test('t-2109 (b): drawsInputBox is the SAME test the menu scan uses (one rule, not two copies)', () => {
  assert.equal(drawsInputBox('❯ '), true);
  assert.equal(drawsInputBox('────────────'), true);
  assert.equal(drawsInputBox('? for shortcuts'), true);
  assert.equal(drawsInputBox('[sudo] password for neindev8:'), false);
  // Behaviour of the extracted-from caller is unchanged: an open menu still blocks, a closed one does not.
  const footer = 'Enter to confirm · Esc to cancel';
  assert.match(String(INTERACTIVE_MENU_BLOCKER(footer)), /interactive menu is open/);
  assert.equal(INTERACTIVE_MENU_BLOCKER(`${footer}\n❯ `), null);
});

// ------------------------------------------------- the incident, through the real submit path

test('t-2109: typeAndSubmit writes NOTHING to the incident screen — no text, no Enter, no attempt', async () => {
  const writes = [];
  const res = await typeAndSubmit({
    write: (data) => { writes.push(data); return { ok: true }; },
    sleep: async () => {},
    screen: () => SUDO_SCREEN,            // the real SUBMIT_BLOCKERS list: no `blockers` override
    promptBlock: () => null
  }, "\x1b[200~You're online as Michael, the orchestrator of the hive.\x1b[201~");
  assert.equal(res.outcome, 'blocked');
  assert.equal(res.reason, PASSWORD_PROMPT_REASON);
  assert.equal(res.typed, false, 'the prompt must not be sitting in sudo as a half-typed password');
  assert.equal(res.enters, 0, 'an Enter here IS the failed authentication attempt');
  assert.deepEqual(writes, [], 'not one byte reached the PTY');
});

test('t-2109: the same delivery to a live engine still goes through (the fix is not a freeze)', async () => {
  const writes = [];
  const res = await typeAndSubmit({
    write: (data) => { writes.push(data); return { ok: true }; },
    sleep: async () => {},
    screen: () => CLAUDE_SCREEN,
    promptBlock: () => ''
  }, '\x1b[200~hello\x1b[201~', { echoWaitMs: 0 });
  assert.notEqual(res.outcome, 'blocked');
  assert.ok(writes.length >= 2, 'the text and its Enter');
  assert.match(writes[0], /hello/);
  assert.equal(writes[writes.length - 1], '\r');
});

test('t-2109: the raw pty stream (escape sequences and all) blocks once stripped, as main passes it', () => {
  const raw = `\x1b[?25l\x1b[32m+ sudo -E bash /tmp/node.sh\x1b[0m\r\n\x1b[1m[sudo] password for neindev8:\x1b[0m`;
  assert.equal(PASSWORD_PROMPT_BLOCKER(screenText(raw)), PASSWORD_PROMPT_REASON);
});

// ---------------------------------------------------------------- the wiring (SOURCE CHECKS)

test('t-2109 [source check]: pty.ts records shellScript on the session and list() exposes it', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /\n  shellScript: boolean;\n/);
  assert.match(pty, /generation: 0,\n\s+shellScript: typeof opts\.shellScript === 'string', \/\/ t-2109/);
  assert.match(pty, /hasOutput: boolean; generation: number; shellScript: boolean \}> \{/);
  assert.match(pty, /generation: s\.generation,\n\s+shellScript: s\.shellScript \/\/ t-2109/);
  // The flag must be set where the session is BUILT, so the install relaunch's new session over
  // the same id starts out false without anyone having to remember to clear it.
  assert.ok(pty.indexOf("shellScript: typeof opts.shellScript === 'string'") < pty.indexOf('this.sessions.set(opts.id, session);'));
});

test('t-2109 [source check]: the preload types it, optional like generation', () => {
  assert.match(src('src/preload/index.ts'), /generation\?: number;\n[\s\S]{0,400}?shellScript\?: boolean;\n\s+\}>> =>\n\s+ipcRenderer\.invoke\('pty:list'\)/);
});

test('t-2109 [source check]: useHive passes the flag at the one chokepoint every delivery crosses', () => {
  const u = src('src/renderer/src/hooks/useHive.ts');
  assert.match(u, /terminalReadyToReceive\(pty\.hasOutput, Date\.now\(\) - started, provider, pty\.shellScript\)/);
  // submitToPty is that chokepoint: every automated write awaits it before touching the PTY.
  const a = u.indexOf('const prev = writeChains.get(ptyId)');
  assert.ok(a !== -1);
  assert.match(u.slice(a, a + 400), /await waitForTerminalReady\(ptyId, provider\);/);
});
