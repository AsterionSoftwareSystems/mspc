'use strict';

/**
 * `<hive>/COMMANDS.md` has ONE reader: the orchestrator. Every pointer at it is
 * god-gated — the two prompt lines sit behind `meta.isGod`, and PROTOCOL.md names
 * it inside "Fleet monitoring (orchestrator)" — and it is one file at the hive
 * root, not one per agent. No worker is ever sent there.
 *
 * It used to render Claude's list unconditionally. A Codex or Grok orchestrator
 * was therefore handed another engine's commands under a "# Claude Code commands"
 * heading: wrong, and authoritative-looking, which is worse than plainly wrong.
 *
 * Three of the thirteen presets ship a table (claude, codex, grok). The other ten
 * do not, and for those the file SAYS SO. That is the decision this test pins: an
 * empty file tells the orchestrator "no commands", Claude's list tells it "use
 * these", and the second is false AND actionable.
 *
 * Exercised end to end through ensureHive(), not by calling the renderer: the
 * point is that the FILE on disk changes with the god's engine.
 *
 * NOT COVERED: that an orchestrator reads or obeys the file. That needs the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { AGENT_PROVIDER_PRESETS, commandGroupsForProvider, providerPreset } = loadTs('src/shared/agentProvider.ts');

/** A hive whose registry already names a god running `provider`. */
function commandsFor(t, provider) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'commands-md-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  if (provider) {
    fs.writeFileSync(
      path.join(home, 'hive', 'registry.json'),
      JSON.stringify({ godId: 'god', agents: { god: { id: 'god', provider, isGod: true } } })
    );
  }
  hive.ensureHive();
  return fs.readFileSync(path.join(home, 'hive', 'COMMANDS.md'), 'utf8');
}

const WITH_TABLE = AGENT_PROVIDER_PRESETS.filter((p) => commandGroupsForProvider(p.id).length > 0).map((p) => p.id);
const WITHOUT_TABLE = AGENT_PROVIDER_PRESETS.filter((p) => commandGroupsForProvider(p.id).length === 0).map((p) => p.id);

test('the split is the one this decision was made for: four engines ship a table, nine do not', () => {
  // kimi joined in t-419, transcribed from the vendor's own slash-command
  // reference. Updated here rather than loosened: the exact split is what this
  // test is for, and it moving is the event worth noticing.
  assert.deepEqual(WITH_TABLE, ['claude', 'codex', 'grok', 'kimi']);
  assert.equal(WITHOUT_TABLE.length, 9, 'nine engines have nothing to list');
});

test('an engine with a table gets ITS OWN commands, not Claude\'s', (t) => {
  for (const id of WITH_TABLE) {
    const md = commandsFor(t, id);
    const preset = providerPreset(id);
    assert.ok(md.startsWith(`# ${preset.label} commands`), `${id}: the heading must name ITS engine`);
    for (const group of commandGroupsForProvider(id)) {
      assert.ok(md.includes(`## ${group.title}`), `${id}: group "${group.title}" must be in the file`);
    }
  }
});

test('a non-Claude orchestrator is never handed Claude branding or Claude CLI advice', (t) => {
  for (const id of AGENT_PROVIDER_PRESETS.map((p) => p.id).filter((id) => id !== 'claude')) {
    const md = commandsFor(t, id);
    // NARROWED in t-419, and narrowed rather than deleted. A blanket ban on the
    // string caught a case it never meant to: kimi's OWN reference documents
    // `/import-from-cc-codex`, "Import Claude Code and Codex instructions, skills
    // and MCP settings into Kimi Code". That is not Claude branding handed to
    // another engine — it is a kimi command that happens to name Claude, and
    // deleting the row to keep the assertion green would have been corrupting the
    // data to fit the test. What the test MEANS is: the file must not present
    // itself as Claude's, and must not carry Claude-only CLI advice. So the
    // string is allowed only on a line that is one of this engine's own rows.
    const ownCommands = commandGroupsForProvider(id).flatMap((g) => g.items).map((i) => i.cmd);
    const strayClaude = md.split('\n')
      .filter((line) => line.includes('Claude Code'))
      .filter((line) => !ownCommands.some((cmd) => line.includes(cmd)));
    assert.deepEqual(strayClaude, [], `${id}: Claude branding outside this engine's own command rows`);
    assert.ok(!md.startsWith('# Claude Code commands'), `${id}: must not be headed as Claude`);
    assert.doesNotMatch(md, /claude agents/, `${id}: the "claude agents" warning is Claude-only`);
    assert.doesNotMatch(md, /claude -p/, `${id}: the headless-query tip is Claude-only`);
  }
});

test('Claude keeps everything it had, including the CLI advice that is true for it', (t) => {
  const md = commandsFor(t, 'claude');
  assert.match(md, /^# Claude Code commands/);
  assert.match(md, /`claude agents` does NOT list your hive siblings/);
  assert.match(md, /claude -p "\.\.\." --output-format json/);
  for (const group of commandGroupsForProvider('claude')) {
    assert.ok(md.includes(`## ${group.title}`), `claude: group "${group.title}" survived`);
  }
});

test('an engine with no table gets the honest line — not an empty file, not a borrowed list', (t) => {
  for (const id of WITHOUT_TABLE) {
    const md = commandsFor(t, id);
    const label = providerPreset(id).label;
    assert.ok(md.trim().length > 200, `${id}: the file must not be effectively empty`);
    assert.ok(
      md.includes(`${label} does not ship a command reference in this app yet`),
      `${id}: it must say plainly that there is no list`
    );
    assert.doesNotMatch(md, /^- `\//m, `${id}: no slash commands may be listed for an engine with no table`);
    assert.match(md, /PROTOCOL\.md/, `${id}: and it must point at the contract that DOES apply`);
  }
});

test('every engine is told how to monitor the floor — that part is the hive\'s, not Claude\'s', (t) => {
  for (const preset of AGENT_PROVIDER_PRESETS) {
    const md = commandsFor(t, preset.id);
    assert.match(md, /`fleet\.json`/, `${preset.id}: fleet.json`);
    assert.match(md, /`registry\.json`/, `${preset.id}: registry.json`);
  }
});

test('a hive with no god yet falls back to Claude rather than failing', (t) => {
  // ensureHive() runs before any agent exists, so "no god registered" is a real
  // state and not an error. Claude is the fork's default engine.
  const md = commandsFor(t, null);
  assert.ok(md.startsWith('# Claude Code commands'));
});

test('the file is rewritten when the god changes engine', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'commands-md-swap-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const file = path.join(home, 'hive', 'COMMANDS.md');

  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  fs.writeFileSync(path.join(home, 'hive', 'registry.json'),
    JSON.stringify({ godId: 'god', agents: { god: { id: 'god', provider: 'claude', isGod: true } } }));
  hive.ensureHive();
  assert.match(fs.readFileSync(file, 'utf8'), /^# Claude Code commands/);

  fs.writeFileSync(path.join(home, 'hive', 'registry.json'),
    JSON.stringify({ godId: 'god', agents: { god: { id: 'god', provider: 'codex', isGod: true } } }));
  hive.ensureHive();
  assert.match(fs.readFileSync(file, 'utf8'), /^# Codex · GPT commands/, 'the reference follows the engine');
});
