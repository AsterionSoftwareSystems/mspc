'use strict';

/**
 * t-2116 — changing a Claude account does not take effect (it reverts to the old one on
 * restart). Human report 2026-11-06: account 1 (default) at 5% weekly, cuenta-2 at 92%;
 * only Oscar and Kelly were meant to be on cuenta-2, but switching an agent BACK to the
 * default and restarting it by hand kept landing it right back on cuenta-2.
 *
 * Root cause (research/munder-difflin/t-2116-accounts-jim.md, P1): the Account picker's
 * "Default (Account 1)" option saved `account: undefined` — the SAME falsy value a
 * brand-new, never-touched agent has. `resolveClaudeAccount`'s `fallback()` cannot tell an
 * EXPLICIT "give me the CLI's own login" apart from "this agent has never named an
 * account at all", so it applied `cfg.defaultClaudeProfileId` (here: cuenta-2) to both —
 * undoing the human's own restart, every single time.
 *
 * P2 (same report): even once the account resolves correctly to "no profile", the spawn
 * only ever WROTE CLAUDE_CONFIG_DIR when a profile existed; with no profile it left the
 * agent's env exactly as inherited from the launching process — which, on Windows, is a
 * `setx CLAUDE_CONFIG_DIR …` the operator exported once and never looked at again.
 *
 * Fix: ACCOUNT_DEFAULT, an explicit sentinel the picker now saves instead of `undefined`
 * (shared/claudeProfiles.ts), short-circuits `resolveClaudeAccount` before `fallback()` and
 * marks the resolution `explicitDefault: true`. `claudeConfigDirOverride` reads that flag —
 * hardened further per kev4 #1 (2026-11-06): it ALWAYS names a dir now (a profile's, or the
 * CLI's own default), never `undefined`, so EVERY Claude spawn gets an explicit
 * CLAUDE_CONFIG_DIR and an inherited one can never silently win, even for an agent/config
 * this feature was never otherwise involved with.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const acc = loadTs('src/shared/claudeProfiles.ts');
const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

const CUENTA2 = { id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/u/.claude-alt' };

/** Kelly's review (KT3): claudeConfigDirOverride no longer takes an env PARAMETER, but
 *  nothing stops a mutant from reaching the ambient `process.env.CLAUDE_CONFIG_DIR` global
 *  directly instead -- in a CLEAN runner env (unset), `?? ''` coincidentally lands on the
 *  same expected value, so the mutant survives unless the test deliberately poisons
 *  process.env first. Runs `fn` with it set to a value the function must NEVER echo back,
 *  then restores whatever was there (or deletes it, if it was never set). */
function withPoisonedConfigDirEnv(fn) {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = '/runner-inherited/.claude-should-never-be-read';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
  }
}

// -------------------------------------------------------------- P1: the sentinel (pure)

test('ACCOUNT_DEFAULT never collides with a generated profile id', () => {
  assert.equal(acc.ACCOUNT_DEFAULT, 'default');
  // nextProfileIdentity only ever mints `cuenta-<n>`, starting at 2 — this is the
  // invariant the sentinel's safety actually rests on.
  assert.equal(acc.nextProfileIdentity([]).id, 'cuenta-2');
  assert.notEqual(acc.nextProfileIdentity([]).id, acc.ACCOUNT_DEFAULT);
});

test('an explicit "Default" choice is NEVER overridden by defaultClaudeProfileId, even when one is configured', () => {
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: 'cuenta-2' };
  const r = acc.resolveClaudeAccount(cfg, { account: acc.ACCOUNT_DEFAULT, command: 'claude' }, '/home/u/.claude-alt');
  assert.equal(r.profile, undefined, 'no profile -- this is the whole point');
  assert.equal(r.warning, undefined, 'an explicit choice is not a fallback and must not look like one');
  assert.equal(r.explicitDefault, true);
  assert.equal(r.command, 'claude');
});

test('an UNSET account (never touched, or a legacy agent) still gets the configured default -- unchanged', () => {
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: 'cuenta-2' };
  const r = acc.resolveClaudeAccount(cfg, { account: undefined, command: 'claude' }, '/home/u/.claude-alt');
  assert.equal(r.profile && r.profile.id, 'cuenta-2', 'this is the ONE case defaultClaudeProfileId should still reach');
  assert.equal(r.explicitDefault, undefined);
});

test('a real profile id still wins over ACCOUNT_DEFAULT semantics entirely (unaffected branch)', () => {
  const cfg = { claudeProfiles: [CUENTA2] };
  const r = acc.resolveClaudeAccount(cfg, { account: 'cuenta-2', command: 'claude' }, '/home/u/.claude-alt');
  assert.equal(r.profile.id, 'cuenta-2');
  assert.equal(r.explicitDefault, undefined);
});

test('ACCOUNT_DEFAULT drops a contradictory claude-alt wrapper command instead of migrating it', () => {
  const cfg = { claudeProfiles: [CUENTA2] };
  const r = acc.resolveClaudeAccount(cfg, { account: acc.ACCOUNT_DEFAULT, command: 'claude-alt --model x' }, '/home/u/.claude-alt');
  assert.equal(r.command, 'claude --model x', 'the wrapper is swapped for the plain binary');
  assert.equal(r.profile, undefined);
  assert.equal(r.migratedFromWrapper, undefined, 'nothing to persist as a migration target -- there is no profile');
});

test('accountChangeStartsNewSession: default -> ACCOUNT_DEFAULT is a no-op; a real account -> ACCOUNT_DEFAULT is a real change', () => {
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: 'cuenta-2' };
  // Both resolve to the SAME dir (cuenta-2's), so no new session.
  assert.equal(acc.accountChangeStartsNewSession(cfg, undefined, 'cuenta-2'), false);
  // Explicit default resolves to NO dir -- moving off a real profile IS a session change.
  assert.equal(acc.accountChangeStartsNewSession(cfg, 'cuenta-2', acc.ACCOUNT_DEFAULT), true);
});

// ----------------------------------------------------------- P2: claudeConfigDirOverride

test('claudeConfigDirOverride: a profile always wins', () => {
  assert.equal(acc.claudeConfigDirOverride({ profile: CUENTA2 }), CUENTA2.configDir);
});

// t-2133 (P0, human report Windows, then Jim's re-measurement against the real CLI, 2.1.319):
// TWO prior answers for the no-profile/explicit-default case were tried and both were wrong
// for the same underlying reason -- F1's `''` resolves the CLI's config dir against the
// spawn's CWD, not $HOME/.claude (the actual Windows credentials bug); naming
// defaultClaudeDir() out loud instead reopens F1's ORIGINAL finding (moves .claude.json
// inside it, de-identifying real agents -- still reproduces on 2.1.319). The only answer
// with no failure mode is `undefined`, on EVERY platform -- the caller must make the var
// genuinely absent, not just unwritten by this one layer (see claudeConfigDirOverride's own
// doc comment, and ptyEnv.ts's `unset` parameter / t2116-account-persist's kev9 test below).
test('claudeConfigDirOverride: an explicit default is undefined, on every platform -- never \'\' (F1\'s old answer) and never defaultClaudeDir() named out loud (t-2133\'s first, also-wrong correction)', () => {
  assert.equal(withPoisonedConfigDirEnv(() => acc.claudeConfigDirOverride({ explicitDefault: true })), undefined);
});

test('claudeConfigDirOverride: nothing configured at all is STILL undefined (kev4 #1\'s "never left to inherit" is now the CALLER\'s job via unset, not this function\'s)', () => {
  assert.equal(withPoisonedConfigDirEnv(() => acc.claudeConfigDirOverride({})), undefined);
});

test('claudeConfigDirOverride: never the literal empty string, and never a named dir, for ANY no-profile resolution (t-2133\'s exact regression, both rounds)', () => {
  for (const resolution of [{ explicitDefault: true }, {}]) {
    const answer = acc.claudeConfigDirOverride(resolution);
    assert.notEqual(answer, '');
    assert.equal(answer, undefined);
  }
});

// --------------------------------------------------------- call sites (SOURCE TEXT)

test('the Default picker option saves ACCOUNT_DEFAULT, not undefined, in both Add and Edit (regression: t-2116 P1)', () => {
  const edit = read('src/renderer/src/components/EditAgentModal.tsx');
  const add = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.match(edit, /\{ id: ACCOUNT_DEFAULT, label: t\('addAgent\.accountDefault'\) \}/);
  assert.match(add, /\{ id: ACCOUNT_DEFAULT, label: tr\('addAgent\.accountDefault'\) \}/);
  // The codex branch's own "default" option is untouched (a different namespace entirely).
  assert.match(edit, /\{ id: undefined, label: codexAccountInfo\.default\?\.label/);
  assert.match(add, /\{ id: undefined, label: codexAccountInfo\.default\?\.label/);
});

test('god keeps its registry account across the renderer rebuild and passes it at every spawn (regression: t-2116 b)', () => {
  const src = read('src/renderer/src/hooks/useHive.ts');
  assert.match(src, /const godAccount = reg\?\.agents\?\.\[GOD_ID\]\?\.account;/);
  assert.match(src, /account: godAccount \?\? null,/, 'the spawn call');
  assert.match(src, /account: godAccount,/, 'the rebuilt Agent object the UI (and every later restart) reads from');
});

test('every claude spawn resolves CLAUDE_CONFIG_DIR from claudeConfigDirOverride and asks ptyEnv to unset it when absent (t-2133, past kev4 #1/P2)', () => {
  const src = read('src/main/index.ts');
  // Kelly's KT2 (mutant review, still true after t-2133): the guard is pinned too (`if
  // (claudeAccount) {`), not just the assignment -- `&& claudeAccount.profile` surviving
  // would skip the write for a no-profile agent, leaving an inherited CLAUDE_CONFIG_DIR
  // untouched.
  assert.match(
    src,
    /if \(claudeAccount\) \{\s*\n\s*const configDirOverride = claudeConfigDirOverride\(claudeAccount\);\s*\n\s*opts\.env = \{ \.\.\.\(opts\.env \?\? \{\}\) \};\s*\n\s*if \(configDirOverride === undefined\) \{\s*\n\s*delete opts\.env\.CLAUDE_CONFIG_DIR;\s*\n\s*opts\.unsetEnv = \[\.\.\.\(opts\.unsetEnv \?\? \[\]\), 'CLAUDE_CONFIG_DIR'\];\s*\n\s*\} else \{\s*\n\s*opts\.env\.CLAUDE_CONFIG_DIR = configDirOverride;\s*\n\s*\}\s*\n\s*\}/
  );
});

// ------------------------------ behavioral: the composed spawn-env pipeline (god's kev9) ---

/** Mirrors spawnAgentCore's exact composition (index.ts, pinned above): resolveClaudeAccount
 *  -> claudeConfigDirOverride -> the LAST env write, through the REAL buildPtyEnv (ptyEnv.ts)
 *  -- not reimplemented, loaded the same way claude-accounts.test.cjs loads it -- so a
 *  regression in any one of the three pieces, or in how they're wired together, shows up here
 *  as a wrong final env. This is what god's kev9 asked for in place of the manual GUI repro
 *  (no Xvfb / headless Electron segfaults on this floor, per Kelly) and what kills Kelly's
 *  KT2/KT3 mutants (review, conv-37189d) under every one of these scenarios at once, not just
 *  the one env each existing test happened to construct by hand. */
function spawnEnv(cfg, requestedAccount, inheritedConfigDir, platform = 'linux') {
  const resolved = acc.resolveClaudeAccount(cfg, { account: requestedAccount, command: 'claude' }, '/home/u/.claude-alt');
  // Kelly's review (KT3): `inheritedConfigDir` below only feeds buildPtyEnv's own `parentEnv`
  // argument -- it does NOT touch the ambient process.env global a mutant could make
  // claudeConfigDirOverride read directly, so this call is poisoned too.
  const configDir = withPoisonedConfigDirEnv(() => acc.claudeConfigDirOverride(resolved));
  const parentEnv = inheritedConfigDir !== undefined
    ? { CLAUDE_CONFIG_DIR: inheritedConfigDir, PATH: '/usr/bin' }
    : { PATH: '/usr/bin' };
  // t-2133 (Jim): mirror index.ts's real call site exactly -- the key is OMITTED from
  // agentEnv AND passed to buildPtyEnv's `unset` so the inherited layer cannot carry it
  // either (CLAUDE_CONFIG_KEEP would otherwise let an inherited value through).
  const agentEnv = configDir === undefined ? {} : { CLAUDE_CONFIG_DIR: configDir };
  const unset = configDir === undefined ? ['CLAUDE_CONFIG_DIR'] : undefined;
  return buildPtyEnv(parentEnv, '/usr/bin', agentEnv, platform, unset);
}

test('kev9: the composed spawn-env pipeline, behaviorally, across every scenario and platform (t-2133 revision, Jim\'s correction)', () => {
  // No profiles configured at all, no account requested — the untouched-agent case (also
  // god's own case at app start, before any UI choice is ever made: resolveClaudeAccount
  // takes no isGod parameter, so this pure pipeline treats god identically to any other
  // claudeProvider agent. God's UI-SEEDING specifics — the picker's default option, the
  // mount-effect seed — are covered separately in t1048-god-account.test.cjs; this test is
  // about the env a spawn actually produces, not which UI control asked for it).
  //
  // t-2133 (Jim): the no-profile/explicit-default case now omits CLAUDE_CONFIG_DIR entirely,
  // on EVERY platform -- not '' (F1's old answer, which resolves the CLI's config dir
  // against the agent's cwd instead of $HOME/.claude) and not the default dir named out loud
  // (t-2133's first, also-wrong correction -- reopens F1's own de-identification finding).
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.ok(!('CLAUDE_CONFIG_DIR' in spawnEnv({}, undefined, undefined, platform)), `${platform}: untouched agent, no inherited value -- key must be absent`);
    // Same, but the launcher happens to have an inherited CLAUDE_CONFIG_DIR — the Windows
    // `setx` case (kev4 #1) — it must NOT survive on ANY platform now (t-2133 closes the
    // darwin exception the first correction had accepted).
    assert.ok(!('CLAUDE_CONFIG_DIR' in spawnEnv({}, undefined, '/launcher/.claude-other', platform)), `${platform}: inherited value must not survive`);
    // An EXPLICIT "default" choice (ACCOUNT_DEFAULT) — kev3/(e)'s exact repro — must land on
    // an absent key too, NEVER on defaultClaudeProfileId, even when one is configured for the
    // human's exact scenario (account 1 default, cuenta-2 near-exhausted), and never on ''
    // or a named default dir (both of t-2133's own wrong answers).
    assert.ok(
      !('CLAUDE_CONFIG_DIR' in spawnEnv({ claudeProfiles: [CUENTA2], defaultClaudeProfileId: 'cuenta-2' }, acc.ACCOUNT_DEFAULT, undefined, platform)),
      `${platform}: explicit default must never resolve to defaultClaudeProfileId's profile`
    );
  }
  // A real profile (cuenta-2) — its own dir, every time, on every platform.
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.equal(spawnEnv({ claudeProfiles: [CUENTA2] }, 'cuenta-2', undefined, platform).CLAUDE_CONFIG_DIR, CUENTA2.configDir);
    // A real profile, with an inherited dir ALSO present — the profile still wins, on every
    // platform (the key-omission only applies to the no-profile branch). This is KT3's old
    // shape (claudeConfigDirOverride falling back to process.env.CLAUDE_CONFIG_DIR): the
    // function no longer even takes an env parameter, so the mutant is structurally
    // impossible to reintroduce here, not merely behaviorally unlikely.
    assert.equal(
      spawnEnv({ claudeProfiles: [CUENTA2] }, 'cuenta-2', '/launcher/.claude-other', platform).CLAUDE_CONFIG_DIR,
      CUENTA2.configDir
    );
  }
});
