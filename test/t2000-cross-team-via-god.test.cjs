'use strict';
/**
 * t-2000 (0.4.673): the cross-team rule, "go through your team's god first", reaches EVERY agent:
 *   - the injected prompt of a Claude spawn (--append-system-prompt) and of a non-Claude spawn;
 *   - <hive>/PROTOCOL.md, which ensureHive() REWRITES on every bootstrap, so the rule must live in
 *     the generated text, not only in a hand-edited live file (that edit is lost at the next start).
 * ONE constant feeds both; these tests read the real spawn output and the real written file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { decoyHome } = require('./helpers/decoy-home.cjs');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};
const { HiveManager, CROSS_TEAM_VIA_GOD } = loadTs('src/main/hive.ts');

const RULE = "When you talk to or send a message to another team (another computer running MSPC 0.4.668 or newer), always go through your team's god first, before going out to the other team.";

function hiveWith(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2000-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  decoyHome(t, 't2000-home-'); // t-2112: a codex spawn writes under homedir()/.codex
  return new HiveManager(() => home);
}

test('t-2000: the rule is exactly the text god set', () => {
  assert.equal(CROSS_TEAM_VIA_GOD, RULE);
});

test('t-2000: a Claude spawn gets the rule as HIVE PROTOCOL rule 6', async (t) => {
  const hive = hiveWith(t);
  const inj = await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, {});
  const prompt = inj.args[inj.args.indexOf('--append-system-prompt') + 1];
  assert.ok(prompt.includes(`\n6. ${RULE}\n`), 'rule 6 of the injected HIVE PROTOCOL list');
});

test('t-2000: a non-Claude spawn gets the same rule (the same injectedPrompt feeds it)', async (t) => {
  const hive = hiveWith(t);
  const inj = await hive.ensureAgent({ id: 'cody-1', name: 'Cody', provider: 'codex', cwd: os.tmpdir() }, {});
  assert.ok(JSON.stringify(inj).includes(JSON.stringify(RULE).slice(1, -1)), 'the codex spawn carries the rule');
});

test('t-2000: PROTOCOL.md carries the rule, and a bootstrap restores it over a live file without it', (t) => {
  const hive = hiveWith(t);
  hive.ensureHive();
  const file = path.join(hive.root(), 'PROTOCOL.md');
  const md = fs.readFileSync(file, 'utf8');
  assert.ok(md.includes('## Other teams: always through your god'));
  assert.ok(md.includes(RULE));
  fs.writeFileSync(file, md.split(RULE).join(''), 'utf8');
  hive.ensureHive();
  assert.ok(fs.readFileSync(file, 'utf8').includes(RULE), 'the generated text, not the live file, is the authority');
});
