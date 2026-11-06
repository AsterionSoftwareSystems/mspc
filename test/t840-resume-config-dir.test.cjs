'use strict';

/**
 * t-840 — THE ORDER WAS REAL, BUT ONLY A SPELLING TEST COULD SEE IT.
 *
 * t-835 taught the resume lookup to search the config dir the CLI will actually run with,
 * and it works: the transcript half is exercised for real in t835-config-dir-resume. What
 * that card left behind is the CHOICE — which of three sources wins — written as an inline
 * `||` chain at the spawn, and pinned by a regex over the source of main/index.ts.
 *
 * Kelly's gate measured the cost. Three mutants of that chain — precedence inverted so an
 * inherited env beats the account profile, the profile route disabled outright, and the
 * profile list emptied before it is offered — survived EVERY behavioural test in the suite
 * and died only against the spelling pin. A rule that only a spelling test can see is a rule
 * that moves the day somebody reformats the line, and the reformat looks like a no-op in
 * review. So this card does what the t-820 pattern does: lift the decision into a pure
 * function and pin it by what it RETURNS.
 *
 * WHY THE PRECEDENCE IS NOT ARBITRARY: the account profile is applied as the last env write
 * before the PTY starts, and the env builder lets it win over anything inherited. The chooser
 * must decide the same way the PTY does or the seeder looks in a directory the CLI will not
 * use — which is t-833 again, one layer over.
 *
 * WHAT THIS DOES NOT PROVE, plainly: these are pure functions, so no test here spawns a PTY,
 * reads a real config or touches a disk. That the SPAWN still hands the chooser the three
 * sources is a call-site claim, and it stays a source-text pin (c5) — thinner than the one it
 * replaces, because the order it used to guard now lives behind a behavioural test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { resolveResumeConfigDir, configDirsFromListing } = loadTs('src/main/claudeProfiles.ts');

const PROFILE = '/home/u/.claude-acct2';
const SPAWN = '/home/u/.claude-spawn';
const INHERIT = '/home/u/.claude-inherited';

// ------------------------------------------------------------------ the order, by behaviour

test('t840-a: the ACCOUNT PROFILE wins over both env sources — the order the PTY ends up in', () => {
  // Kills "precedence inverted" and "profile route disabled": both return an env value here.
  assert.equal(
    resolveResumeConfigDir(PROFILE, { CLAUDE_CONFIG_DIR: SPAWN }, { CLAUDE_CONFIG_DIR: INHERIT }),
    PROFILE
  );
});

test('t840-b: with no profile, the value handed to THIS spawn beats what the process inherited', () => {
  assert.equal(
    resolveResumeConfigDir(undefined, { CLAUDE_CONFIG_DIR: SPAWN }, { CLAUDE_CONFIG_DIR: INHERIT }),
    SPAWN
  );
});

test('t840-c: with neither, the inherited value is used rather than nothing', () => {
  assert.equal(resolveResumeConfigDir(undefined, undefined, { CLAUDE_CONFIG_DIR: INHERIT }), INHERIT);
  assert.equal(resolveResumeConfigDir(undefined, {}, { CLAUDE_CONFIG_DIR: INHERIT }), INHERIT);
});

test('t840-d: no source anywhere yields undefined, not an empty string', () => {
  // undefined is what the seeder reads as "use the default account"; '' would be a config dir
  // named '', and the root builder would have to defend against it a second time.
  assert.equal(resolveResumeConfigDir(undefined, undefined, {}), undefined);
  assert.equal(resolveResumeConfigDir('', { CLAUDE_CONFIG_DIR: '' }, { CLAUDE_CONFIG_DIR: '' }), undefined);
});

test('t840-e: an EMPTY source is absent — the next source wins (|| , never ??)', () => {
  // A `??` here would make '' win and send the lookup to a root named ''. This is the case
  // that tells the two operators apart, so it is pinned rather than left to the reading.
  assert.equal(resolveResumeConfigDir('', { CLAUDE_CONFIG_DIR: SPAWN }, { CLAUDE_CONFIG_DIR: INHERIT }), SPAWN);
  assert.equal(resolveResumeConfigDir(undefined, { CLAUDE_CONFIG_DIR: '' }, { CLAUDE_CONFIG_DIR: INHERIT }), INHERIT);
});

test('t840-f: whitespace-only still WINS here and is returned verbatim — the trim stays downstream', () => {
  // The guard that turns '   ' into "no config dir" lives in the root builder and is pinned
  // there (t835 t9), on the env route that has no second belt. Trimming here as well would put
  // one load-bearing rule in two places and change which source wins: '   ' from a profile
  // would start falling through to the env instead of resolving to the default account.
  // This case exists to make that "improvement" fail loudly.
  assert.equal(resolveResumeConfigDir('   ', { CLAUDE_CONFIG_DIR: SPAWN }, { CLAUDE_CONFIG_DIR: INHERIT }), '   ');
  assert.equal(resolveResumeConfigDir(undefined, { CLAUDE_CONFIG_DIR: ' ' }, { CLAUDE_CONFIG_DIR: INHERIT }), ' ');
});

// ------------------------------------------------- every known dir, by behaviour

const listing = (profiles, legacy) => ({
  profiles: profiles.map((configDir, i) => ({ id: `p${i}`, configDir, login: 'logged-in', isDefault: false })),
  builtin: { configDir: '/home/u/.claude', login: 'logged-in' },
  legacy: legacy ? { configDir: legacy, registered: false } : null
});

test('t840-g: EVERY registered profile is offered, not just the built-in login', () => {
  // Kills "the profile list is emptied before it is offered", which is invisible to any test
  // that only checks the built-in dir is present — and that was the only check there was.
  assert.deepEqual(
    configDirsFromListing(listing(['/home/u/.claude-a', '/home/u/.claude-b'])),
    ['/home/u/.claude', '/home/u/.claude-a', '/home/u/.claude-b']
  );
});

test('t840-h: the built-in login comes first and an unregistered legacy dir comes last', () => {
  assert.deepEqual(
    configDirsFromListing(listing(['/home/u/.claude-a'], '/home/u/.claude-alt')),
    ['/home/u/.claude', '/home/u/.claude-a', '/home/u/.claude-alt']
  );
});

test('t840-i: no legacy dir means no empty slot in the list', () => {
  const dirs = configDirsFromListing(listing([]));
  assert.deepEqual(dirs, ['/home/u/.claude']);
  assert.ok(dirs.every((d) => typeof d === 'string' && d), 'no undefined or empty entries');
});

// ------------------------------------------------- call sites (SOURCE TEXT, weaker — labelled)

const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('c5: the spawn hands the chooser all three sources, in that order (call site, not executed)', () => {
  // The pure function can only be right about a source the caller actually passes. This is the
  // one claim the behavioural cases above cannot make, so it stays text — but it now guards a
  // call, not an algorithm.
  // t-2116 (F4, Jim's review): the first source now falls to the CLI's own default dir for a
  // real claudeAccount resolution with no profile, never through opts.env/process.env (those
  // two now matter only for a non-claude spawn, where claudeAccount is null).
  assert.match(
    indexSrc,
    /resolveResumeConfigDir\(\s*claudeAccount\?\.profile\?\.configDir \?\? \(claudeAccount \? defaultClaudeDir\(\) : undefined\),\s*opts\.env,\s*process\.env\s*\)/
  );
});

test('c6: session:resolveCwd builds its dir list through the pure function (call site, not executed)', () => {
  assert.match(indexSrc, /configDirsFromListing\(listClaudeProfiles\(readConfig\(\), \{ legacyDir: legacyClaudeAltDir\(\) \}\)\)/);
});
