'use strict';

/**
 * MULTI-ACCOUNT, STAGE 1 — THE BACKEND. (t-480; design t-478 by Jim)
 *
 * A Claude account is a named CLAUDE_CONFIG_DIR with its own CLI login. The app
 * stores paths and labels only; the spawn sets CLAUDE_CONFIG_DIR from the agent's
 * account; ~/.claude-alt (the operator's wrapper dir) is adopted as-is.
 *
 * Pinned here:
 *  - ZERO CHANGE: no profiles, no default, no account, plain command → no env, no rewrite.
 *  - an account sets CLAUDE_CONFIG_DIR, and buildPtyEnv's layer 3 makes it win over an
 *    inherited one — through the REAL ptyEnv, not a copy of its rule;
 *  - a missing account/default falls back WITH a warning, never silently;
 *  - claude-alt maps to its registered profile and is folded to plain `claude`, args
 *    byte for byte; unregistered, it is left exactly as it is;
 *  - the pickers can no longer drop the account (the AddAgentModal:236-239 bug);
 *  - nothing is persisted but {id, label, configDir} — a token field is dropped;
 *  - login state by file EXISTENCE: the probe never opens a file;
 *  - removing a profile never touches its folder.
 *
 * WHAT THIS DOES NOT PROVE: that `claude /login` in the ephemeral PTY completes a
 * real login (no CLI runs here), that a real spawn lands in the account (the env is
 * pinned up to buildPtyEnv; ptyManager.spawn is not driven), or that macOS reports
 * 'unknown' correctly with a Keychain login — it is asserted from the rule, not
 * observed on a Mac. The UI is Kevin's (stage 1 UI card).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// t-590 S12: main words a new account's default label in the UI language (`mainUi.accountN`); main's language is
// its fallback, en, in this process. The id (`cuenta-N`) is config data and stays.
const accountN = (n) => JSON.parse(read('src/renderer/src/i18n/locales/en.json')).mainUi.accountN.replace('{{n}}', String(n));
const acc = loadTs('src/shared/claudeProfiles.ts');
const mainAcc = loadTs('src/main/claudeProfiles.ts');
const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

const LEGACY = '/home/u/.claude-alt';
const P2 = { id: 'cuenta-2', label: 'Cuenta 2', configDir: LEGACY };
const P3 = { id: 'cuenta-3', label: 'Max 20 — B', configDir: '/data/claude-profiles/cuenta-3' };

test('zero change: no profiles, no default, no account, plain command → nothing at all', () => {
  for (const cfg of [{}, { claudeProfiles: [] }, { claudeProfiles: [P3] }]) {
    assert.deepEqual(acc.resolveClaudeAccount(cfg, { command: 'claude' }, LEGACY), { command: 'claude' });
  }
  assert.deepEqual(acc.resolveClaudeAccount({}, { command: 'claude --model claude-fable-5' }, LEGACY),
    { command: 'claude --model claude-fable-5' });
  // t-2116 (kev4 #1) / t-2133 (P0, Windows regression, corrected TWICE -- Jim's
  // re-measurement against the real CLI, 2.1.319): `resolveClaudeAccount` itself is
  // unchanged for this case (asserted above — the command string stays plain), but the SPAWN
  // no longer leaves CLAUDE_CONFIG_DIR untouched: claudeConfigDirOverride answers `undefined`
  // for the no-profile case now, on EVERY platform (neither F1's `''` -- which resolves the
  // CLI's config dir against the agent's cwd, not $HOME/.claude -- nor a named default dir --
  // which moves .claude.json inside it, de-identifying real agents, still true on 2.1.319),
  // and the call site asks ptyEnv.ts to `unset` the key so an inherited CLAUDE_CONFIG_DIR (a
  // Windows `setx`, set once, long forgotten) can never silently win either.
  // Kelly's KT2 (mutant review, still true after t-2133): the GUARD itself must be pinned
  // too, not just the assignment inside it -- `if (claudeAccount) {` -> `if (claudeAccount &&
  // claudeAccount.profile) {` survived every behavioural test (it only ever SKIPS the write
  // for a no-profile agent, leaving whatever CLAUDE_CONFIG_DIR was already there -- possibly
  // inherited -- untouched), because nothing pinned the guard's own condition.
  assert.match(
    read('src/main/index.ts'),
    /if \(claudeAccount\) \{\s*\n\s*const configDirOverride = claudeConfigDirOverride\(claudeAccount\);\s*\n\s*opts\.env = \{ \.\.\.\(opts\.env \?\? \{\}\) \};\s*\n\s*if \(configDirOverride === undefined\) \{\s*\n\s*delete opts\.env\.CLAUDE_CONFIG_DIR;\s*\n\s*opts\.unsetEnv = \[\.\.\.\(opts\.unsetEnv \?\? \[\]\), 'CLAUDE_CONFIG_DIR'\];\s*\n\s*\} else \{\s*\n\s*opts\.env\.CLAUDE_CONFIG_DIR = configDirOverride;\s*\n\s*\}\s*\n\s*\}/
  );
});

test('kev4 #1 / t-2133 (Jim\'s correction): an agent that NEVER named an account gets NO CLAUDE_CONFIG_DIR at all -- an inherited one cannot win, on any platform (Windows setx)', () => {
  // The exact shape of the human's Windows report: a `setx CLAUDE_CONFIG_DIR` set once (when a
  // second account was first configured by hand) lingers in every later launch's environment,
  // for an agent this feature was never otherwise involved with (no profiles, no default, no
  // account ever named -- resolveClaudeAccount's "zero change" case, asserted above).
  const resolved = acc.resolveClaudeAccount({}, { command: 'claude' }, LEGACY);
  // Kelly's review (KT3): a mutant can make claudeConfigDirOverride read process.env.
  // CLAUDE_CONFIG_DIR directly and still pass in a CLEAN runner env, where
  // process.env.CLAUDE_CONFIG_DIR is unset and the wrong answer coincidentally matches.
  // Setting it here to something else makes that mutant's wrong answer actually visible.
  const prevEnv = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = '/runner-inherited/.claude-should-never-be-read';
  let configDir;
  try {
    configDir = acc.claudeConfigDirOverride(resolved);
  } finally {
    if (prevEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevEnv;
  }
  assert.equal(configDir, undefined, 't-2133 (Jim): never \'\' (resolves the CLI\'s config dir against the cwd -- the actual Windows credentials bug) and never a named default dir (moves .claude.json inside it, de-identifying real agents) -- undefined on every platform, never process.env regardless of what the test runner itself happens to have set');
  // t-2133 (Jim): `undefined` alone is not enough -- index.ts's real call site also asks
  // ptyEnv.ts to `unset` the key so the INHERITED launcher value cannot survive either
  // (CLAUDE_CONFIG_KEEP would otherwise let it through, same as any operator export).
  const env = buildPtyEnv({ CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' }, '/bin', {}, 'linux', ['CLAUDE_CONFIG_DIR']);
  assert.ok(!('CLAUDE_CONFIG_DIR' in env), 'the key must be genuinely absent -- the inherited launcher dir cannot survive, and no default dir is named in its place');
});

test('kev4 #4: defaultClaudeDir is platform-aware by construction -- correct on Windows too', () => {
  const src = read('src/main/claudeProfiles.ts');
  assert.match(src, /export function defaultClaudeDir\(\): string \{\s*\n\s*return join\(homedir\(\), '\.claude'\);\s*\n\s*\}/,
    'join(homedir(), …) resolves through the ACTUAL runtime platform -- never a hardcoded unix separator');
  // path.join/path.win32.join are Node's own platform-aware primitives; this documents the
  // Windows shape defaultClaudeDir() produces when it actually runs there (join uses win32
  // semantics on win32, same function, same call — not re-implemented here).
  assert.equal(path.win32.join('C:\\Users\\human', '.claude'), 'C:\\Users\\human\\.claude');
});

test('an account sets CLAUDE_CONFIG_DIR, and it beats one inherited from the launcher', () => {
  const r = acc.resolveClaudeAccount({ claudeProfiles: [P2, P3] }, { account: 'cuenta-3', command: 'claude' }, LEGACY);
  assert.equal(r.profile.configDir, P3.configDir);
  assert.equal(r.command, 'claude', 'the command string is not touched');
  assert.equal(r.warning, undefined);
  const env = buildPtyEnv({ CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' }, '/bin', { CLAUDE_CONFIG_DIR: r.profile.configDir }, 'linux');
  assert.equal(env.CLAUDE_CONFIG_DIR, P3.configDir, 'layer 3 (agentEnv) must win over the inherited dir');
  // The default account applies to an agent that names none.
  const d = acc.resolveClaudeAccount({ claudeProfiles: [P2, P3], defaultClaudeProfileId: 'cuenta-2' }, { command: 'claude' }, LEGACY);
  assert.equal(d.profile.id, 'cuenta-2');
});

test('a deleted or missing account degrades to the default WITH a warning, never silently', () => {
  const cfg = { claudeProfiles: [P3], defaultClaudeProfileId: 'cuenta-3' };
  const r = acc.resolveClaudeAccount(cfg, { account: 'cuenta-9', command: 'claude' }, LEGACY);
  assert.equal(r.profile.id, 'cuenta-3', 'falls back to the default');
  assert.match(r.warning, /"cuenta-9" .* no longer exists; it is running on Max 20 — B instead/);
  const noDefault = acc.resolveClaudeAccount({ claudeProfiles: [P3] }, { account: 'gone', command: 'claude' }, LEGACY);
  assert.equal(noDefault.profile, undefined);
  assert.match(noDefault.warning, /running on the default Claude login/);
  const badDefault = acc.resolveClaudeAccount({ claudeProfiles: [P3], defaultClaudeProfileId: 'x' }, { command: 'claude' }, LEGACY);
  assert.equal(badDefault.profile, undefined);
  assert.match(badDefault.warning, /The default account "x" no longer exists/);
  // The spawn surfaces it: console, log.jsonl and the spawn result.
  const idx = read('src/main/index.ts');
  assert.match(idx, /hive\.appendLog\(\{ kind: 'account-fallback'/);
  assert.match(idx, /\.\.\.\(a\.warning \? \{ accountWarning: a\.warning \} : \{\}\)/);
  assert.match(idx, /account: claudeAccount\.warning \? requestedAccount : \(claudeAccount\.explicitDefault \? ACCOUNT_DEFAULT : claudeAccount\.profile\?\.id\)/,
    'after a fallback the registry keeps the account ASKED for, so the warning repeats; an EXPLICIT default records the sentinel, not undefined (t-2116 F3)');
});

test('claude-alt: registered → folded into the account, args byte for byte; unregistered → left alone', () => {
  const cmd = 'claude-alt --model "Claude Fable 5" --permission-mode bypassPermissions';
  const reg = acc.resolveClaudeAccount({ claudeProfiles: [P2] }, { command: cmd }, LEGACY);
  assert.equal(reg.profile.id, 'cuenta-2');
  assert.equal(reg.command, 'claude --model "Claude Fable 5" --permission-mode bypassPermissions');
  assert.equal(reg.migratedFromWrapper, true);
  assert.equal(acc.normalizeLegacyCommand('/home/u/.local/bin/claude-alt -c'), 'claude -c', 'by path too');
  const unreg = acc.resolveClaudeAccount({}, { command: cmd }, LEGACY);
  assert.deepEqual(unreg, { command: cmd, legacyUnregistered: true }, 'the wrapper keeps selecting its account; nothing changes');
  // An explicit account wins over the wrapper, whose own export would otherwise override the env.
  const both = acc.resolveClaudeAccount({ claudeProfiles: [P2, P3] }, { account: 'cuenta-3', command: 'claude-alt' }, LEGACY);
  assert.equal(both.profile.id, 'cuenta-3');
  assert.equal(both.command, 'claude');
  assert.equal(acc.usesClaudeAltWrapper('claude'), false);
  assert.equal(acc.usesClaudeAltWrapper('my-claude-alt-ish'), false);
});

test('the pickers can no longer drop the account (regression: AddAgentModal:236-239)', () => {
  // The model picker rebuilds the command from the preset; a claude-alt agent stays claude-alt.
  assert.equal(acc.keepLegacyWrapper('claude-alt --model a', 'claude --model b'), 'claude-alt --model b');
  assert.equal(acc.keepLegacyWrapper('claude --model a', 'claude --model b'), 'claude --model b');
  assert.equal(acc.keepLegacyWrapper('claude-alt', 'codex -m gpt'), 'codex -m gpt', 'switching engine is a real change');
  const add = read('src/renderer/src/components/AddAgentModal.tsx');
  const pickModel = add.slice(add.indexOf('const pickModel = '), add.indexOf('const pickProvider = '));
  assert.match(pickModel, /setCommand\(keepLegacyWrapper\(command, buildSpawnCommand\(config, id, provider\)\)\);/);
  const pickModelCode = pickModel.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(pickModelCode, /setAccount|\baccount\s*:/, 'the model picker must never touch the account');
  assert.match(add, /setCommand\(keepLegacyWrapper\(command, buildSpawnCommand\(config, nextModel, id\)\)\);/);
  assert.match(read('src/renderer/src/components/EditAgentModal.tsx'), /keepLegacyWrapper\(agent\.command, buildSpawnCommand\(config, model, provider\)\)/);
  // The account is its own field, carried on every respawn path.
  assert.match(read('src/renderer/src/store/store.ts'), /\n  account\?: string;\n/);
  for (const f of ['src/renderer/src/hooks/useRestoreTeam.ts', 'src/renderer/src/hooks/useHive.ts']) {
    assert.match(read(f), /account: a\.account \?\? null/, f);
  }
  // t-1048: CommandCenterPanel's own spawnPty call gained an explicit override for god's
  // engine-row account picker, but every OTHER caller (every existing one) still falls back to
  // `a.account` unchanged — same guarantee this test pins for the other two call sites above.
  assert.match(read('src/renderer/src/components/CommandCenterPanel.tsx'),
    /account: \('account' in opts \? opts\.account : a\.account\) \?\? null/);
});

test('only {id, label, configDir} is ever kept — a token field is dropped', () => {
  const clean = acc.sanitizeClaudeProfiles([
    { id: 'cuenta-2', label: ' Cuenta 2 ', configDir: '/x/.claude-alt/', token: 'sk-ant-SECRET', oauth: { a: 1 } },
    { id: 'rel', label: 'relative', configDir: 'relative/dir' },
    { id: 'cuenta-2', label: 'dup', configDir: '/y' },
    { id: 'Bad Id', label: 'x', configDir: '/z' },
    'nope', null
  ]);
  assert.deepEqual(clean, [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: '/x/.claude-alt' }]);
  assert.ok(!JSON.stringify(clean).includes('SECRET'));
  assert.deepEqual(acc.nextProfileIdentity([]), { id: 'cuenta-2', n: 2 }, "the CLI's own login is account 1");
  assert.deepEqual(acc.nextProfileIdentity([P2]), { id: 'cuenta-3', n: 3 });
});

test('changing an account starts a new session — the flag the UI warns with', () => {
  const cfg = { claudeProfiles: [P2, P3], defaultClaudeProfileId: 'cuenta-2' };
  assert.equal(acc.accountChangeStartsNewSession(cfg, 'cuenta-2', 'cuenta-3'), true);
  assert.equal(acc.accountChangeStartsNewSession(cfg, 'cuenta-3', 'cuenta-3'), false);
  assert.equal(acc.accountChangeStartsNewSession(cfg, undefined, 'cuenta-2'), false, 'unset = the default, which IS cuenta-2');
  assert.equal(acc.accountChangeStartsNewSession({}, undefined, undefined), false);
});

test('main: login state by file existence, ~/.claude-alt offered, add/register/remove never touch a folder', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-accounts-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const legacy = path.join(tmp, '.claude-alt'); const builtin = path.join(tmp, '.claude');
  fs.mkdirSync(legacy); fs.mkdirSync(builtin);
  fs.writeFileSync(path.join(legacy, '.credentials.json'), 'NOT-A-REAL-TOKEN-and-never-read');
  assert.equal(mainAcc.probeLogin(legacy, 'linux'), 'logged-in');
  assert.equal(mainAcc.probeLogin(builtin, 'linux'), 'logged-out');
  assert.equal(mainAcc.probeLogin(builtin, 'darwin'), 'unknown', 'macOS keeps the token in the Keychain');
  assert.equal(mainAcc.probeLogin(path.join(tmp, 'nope'), 'linux'), 'missing-dir');

  let cfg = {};
  let list = mainAcc.listClaudeProfiles(cfg, { legacyDir: legacy, builtinDir: builtin, platform: 'linux' });
  assert.deepEqual(list.legacy, { configDir: legacy, registered: false });
  assert.deepEqual(list.profiles, []);

  const reg = mainAcc.registerLegacyProfile(cfg, legacy);
  assert.equal(reg.ok, true);
  assert.deepEqual(reg.profile, { id: 'cuenta-2', label: accountN(2), configDir: legacy });
  cfg = { claudeProfiles: reg.claudeProfiles };
  list = mainAcc.listClaudeProfiles(cfg, { legacyDir: legacy, builtinDir: builtin, platform: 'linux' });
  assert.deepEqual(list.legacy, { configDir: legacy, registered: true, profileId: 'cuenta-2' });
  assert.equal(list.profiles[0].login, 'logged-in');

  const added = mainAcc.addClaudeProfile(cfg, {}, tmp);
  assert.equal(added.ok, true);
  assert.equal(added.profile.label, accountN(3));
  assert.equal(added.profile.configDir, path.join(tmp, 'claude-profiles', 'cuenta-3'));
  assert.ok(fs.statSync(added.profile.configDir).isDirectory(), 'an empty dir for the CLI to log into');
  // NTFS has no POSIX mode bits — the mkdir mode option is a no-op on win32,
  // so this assertion cannot hold there (t-2154).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(added.profile.configDir).mode & 0o077, 0, 'private to the user (0700)');
  }
  assert.equal(mainAcc.addClaudeProfile(cfg, { configDir: 'relative' }, tmp).ok, false);
  assert.equal(mainAcc.addClaudeProfile(cfg, { configDir: legacy }, tmp).ok, false, 'no duplicate folder');

  const removed = mainAcc.removeClaudeProfile({ claudeProfiles: reg.claudeProfiles, defaultClaudeProfileId: 'cuenta-2' }, 'cuenta-2');
  assert.deepEqual(removed, { claudeProfiles: [], defaultClaudeProfileId: undefined });
  assert.ok(fs.existsSync(path.join(legacy, '.credentials.json')), 'removing an account leaves its folder and login alone');
});

test('main: the credential probe never opens a file, and the module never deletes one', () => {
  const src = read('src/main/claudeProfiles.ts');
  assert.doesNotMatch(src, /readFile|createReadStream|openSync|readdir/, 'existence only');
  assert.doesNotMatch(src, /rmSync|unlink|rmdir|rename\(|writeFile/, 'nothing here deletes or rewrites a config dir');
  assert.match(src, /existsSync\(join\(dir, n\)\)/);
});

test('main: the IPC surface Kevin builds on', async () => {
  const handlers = {};
  let cfg = {}; let login = null;
  mainAcc.registerClaudeProfileIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    readConfig: () => cfg,
    writeConfig: (patch) => { cfg = { ...cfg, ...patch }; return cfg; },
    userDataDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'md-ud-')),
    spawnLogin: (_evt, p) => { login = p; return { ok: true, ptyId: `claude-login-${p.id}-1` }; }
  });
  assert.deepEqual(Object.keys(handlers).sort(), [
    'claudeProfiles:add', 'claudeProfiles:list', 'claudeProfiles:login', 'claudeProfiles:registerLegacy',
    'claudeProfiles:remove', 'claudeProfiles:rename', 'claudeProfiles:setDefault'
  ]);
  const a = await handlers['claudeProfiles:add']({}, { label: 'Max B' });
  assert.equal(a.ok, true); assert.equal(cfg.claudeProfiles[0].label, 'Max B');
  assert.equal((await handlers['claudeProfiles:setDefault']({}, 'nope')).ok, false);
  assert.equal((await handlers['claudeProfiles:setDefault']({}, a.profile.id)).ok, true);
  assert.equal(cfg.defaultClaudeProfileId, a.profile.id);
  const l = await handlers['claudeProfiles:login']({}, a.profile.id);
  assert.deepEqual(login, { id: a.profile.id, configDir: a.profile.configDir });
  assert.equal(l.ptyId, `claude-login-${a.profile.id}-1`);
  assert.equal((await handlers['claudeProfiles:login']({}, 'ghost')).ok, false);
  // index.ts wires the login as the CLI's own /login with ONLY the config dir changed.
  assert.match(read('src/main/index.ts'), /command: 'claude', args: \['\/login'\], env: \{ CLAUDE_CONFIG_DIR: p\.configDir \}/);
});
