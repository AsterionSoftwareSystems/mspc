'use strict';

/**
 * t-2120 (Jim's review, review-t2116-jim.md, P3-D3): F3 (index.ts's registry write for an
 * explicit "default" account choice) was pinned by a SOURCE REGEX only — nothing drove the
 * actual round trip: registry write (ACCOUNT_DEFAULT) -> useHive.ts's god-bootstrap seed ->
 * spawnAgentCore's requestedAccount computation -> resolveClaudeAccount again. A refactor
 * that kept the regex's shape but changed what any one of the three pieces DOES with the
 * value would stay green forever.
 *
 * This file composes the REAL expressions from the three call sites (extracted from their
 * actual source text, not reimplemented by hand — a hand-copy can drift silently from the
 * file it claims to test, which is exactly the gap this card exists to close) and chains them
 * exactly as a restart really would:
 *
 *   resolveClaudeAccount (1st spawn)
 *     -> index.ts's registry-write ternary               (what gets recorded on disk)
 *     -> useHive.ts's `godAccount` read + `?? null`       (what the NEXT bootstrap sends)
 *     -> index.ts's requestedAccount ternary              (what spawnAgentCore resolves with)
 *     -> resolveClaudeAccount (2nd spawn)
 *
 * The human's exact bug (review-t2116-jim.md, F3): god picks "Default" while
 * `defaultClaudeProfileId` names cuenta-2. Without the fix, the round trip silently drops the
 * explicit choice at the registry-write step (records `undefined`, identical to "never
 * named"), and the 2nd resolveClaudeAccount reverts to cuenta-2 — on every restart, forever.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const acc = loadTs('src/shared/claudeProfiles.ts');
const { ACCOUNT_DEFAULT } = acc;

const LEGACY_DIR = '/home/u/.claude-alt';
const CUENTA2 = { id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/u/.claude-2' };
const CUENTA3 = { id: 'cuenta-3', label: 'Cuenta 3', configDir: '/home/u/.claude-3' };
const GOD_ID = 'god'; // useHive.ts's own constant (`const GOD_ID = 'god';`) — not reimported,
// just matched: the extraction below runs useHive.ts's REAL expression, this is only the
// argument it's called with.

// ----------------------------------------------- extraction: index.ts's requestedAccount ------

/** spawnAgentCore's exact computation (index.ts), run for real via the literal source text —
 *  a hand-copy would not notice if this ever changed shape. */
function extractRequestedAccountFn(src) {
  const stmt = '  const requestedAccount = opts.account === null ? undefined\n'
    + '    : (opts.account ?? opts.hive?.account ?? hive.registeredAccount(opts.hive?.id));';
  assert.ok(src.includes(stmt), "spawnAgentCore's requestedAccount computation must still read this exact way (index.ts)");
  return new Function('opts', 'hive', `${stmt}\nreturn requestedAccount;`);
}

// ------------------------------------------- extraction: index.ts's registry-write ternary ----

/** t-2116 F3's fix, run for real: what spawnAgentCore writes into `opts.hive.account` after a
 *  successful (non-warning) Claude resolution. */
function extractRegistryWriteFn(src) {
  const callSite = "account: claudeAccount.warning ? requestedAccount : "
    + "(claudeAccount.explicitDefault ? ACCOUNT_DEFAULT : claudeAccount.profile?.id)";
  assert.ok(src.includes(callSite), 'the registry-write call site (index.ts, F3) must still read this exact way');
  const expr = callSite.slice('account: '.length);
  return new Function('claudeAccount', 'requestedAccount', 'ACCOUNT_DEFAULT', `return (${expr});`);
}

// ------------------------------------- extraction: useHive.ts's god-bootstrap seed ------------

/** useHive.ts's god bootstrap effect, run for real: reads the registry's recorded account back
 *  out, then hands `?? null` to the NEXT spawnPty call (spawnAgentCore's `opts.account`). */
function extractGodSeedFn(src) {
  const readLine = "const godAccount = reg?.agents?.[GOD_ID]?.account;";
  const spawnArgLine = "account: godAccount ?? null,";
  assert.ok(src.includes(readLine), 'useHive.ts must still read the registered account this exact way');
  assert.ok(src.includes(spawnArgLine), 'useHive.ts must still pass godAccount ?? null to the next spawnPty call');
  const expr = spawnArgLine.slice('account: '.length, -','.length);
  return new Function('reg', 'GOD_ID', `${readLine}\nconst spawnArg = (${expr});\nreturn { godAccount, spawnArg };`);
}

const indexSrc = read('src/main/index.ts');
const useHiveSrc = read('src/renderer/src/hooks/useHive.ts');
const requestedAccountOf = extractRequestedAccountFn(indexSrc);
const registryWriteOf = extractRegistryWriteFn(indexSrc);
const godSeedOf = extractGodSeedFn(useHiveSrc);

/** The full round trip, exactly as a restart really runs it:
 *  1st spawn's resolution -> registry write -> next bootstrap's seed -> requestedAccount ->
 *  2nd spawn's resolution. `registeredAccount` mirrors `hive.registeredAccount(agentId)`
 *  (hive.ts): it reads the SAME registry object the write just produced. */
function roundTrip(cfg, firstRequestedAccount) {
  const claudeAccount1 = acc.resolveClaudeAccount(cfg, { account: firstRequestedAccount, command: 'claude' }, LEGACY_DIR);
  const storedAccount = registryWriteOf(claudeAccount1, firstRequestedAccount, ACCOUNT_DEFAULT);
  const reg = { agents: { [GOD_ID]: { account: storedAccount } } };
  const { godAccount, spawnArg } = godSeedOf(reg, GOD_ID);
  const hiveStub = { registeredAccount: (id) => reg.agents[id]?.account };
  const requestedAccount2 = requestedAccountOf({ account: spawnArg, hive: { id: GOD_ID } }, hiveStub);
  const claudeAccount2 = acc.resolveClaudeAccount(cfg, { account: requestedAccount2, command: 'claude' }, LEGACY_DIR);
  return { claudeAccount1, storedAccount, godAccount, spawnArg, requestedAccount2, claudeAccount2 };
}

// --------------------------------------------------------------------------------- the round trip

test("D3: the human's exact scenario — god picks ACCOUNT_DEFAULT while defaultClaudeProfileId names cuenta-2 — survives a full restart round trip", () => {
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: CUENTA2.id };
  const r = roundTrip(cfg, ACCOUNT_DEFAULT);

  assert.equal(r.claudeAccount1.explicitDefault, true, 'the first resolution recognizes the explicit sentinel');
  assert.equal(r.storedAccount, ACCOUNT_DEFAULT, 'the registry write records the sentinel, not undefined (F3)');
  assert.equal(r.spawnArg, ACCOUNT_DEFAULT, 'useHive.ts hands the sentinel to the next spawn — NOT null: null is '
    + 'indistinguishable from "never named" and would fall through to fallback() (the bug)');
  assert.equal(r.requestedAccount2, ACCOUNT_DEFAULT, 'spawnAgentCore resolves the next requestedAccount back to the sentinel');
  assert.equal(r.claudeAccount2.explicitDefault, true, 'the SECOND resolution — after the full round trip — still recognizes it');
  assert.equal(r.claudeAccount2.profile, undefined, 'and crucially never lands on cuenta-2, the human\'s exact complaint');
});

test('CONTROL: reproducing the F3 bug by hand (registry write drops explicitDefault) breaks the round trip exactly as described', () => {
  // Not extracted from source — this is the OLD, broken shape (`account: claudeAccount.profile?.id`),
  // run by hand to prove the round trip above is not vacuously true. `undefined` for an explicit
  // default looks identical to "never named an account", which is the whole bug.
  const brokenRegistryWrite = (claudeAccount) => claudeAccount.profile?.id;
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: CUENTA2.id };

  const claudeAccount1 = acc.resolveClaudeAccount(cfg, { account: ACCOUNT_DEFAULT, command: 'claude' }, LEGACY_DIR);
  const storedAccount = brokenRegistryWrite(claudeAccount1);
  assert.equal(storedAccount, undefined, 'the broken write drops the sentinel');
  const reg = { agents: { [GOD_ID]: { account: storedAccount } } };
  const { spawnArg } = godSeedOf(reg, GOD_ID);
  assert.equal(spawnArg, null, 'godAccount ?? null: undefined reads as "never named", so this sends null');
  const hiveStub = { registeredAccount: (id) => reg.agents[id]?.account };
  const requestedAccount2 = requestedAccountOf({ account: spawnArg, hive: { id: GOD_ID } }, hiveStub);
  assert.equal(requestedAccount2, undefined, 'null -> undefined, then nothing else names an account, so fallback() runs next');
  const claudeAccount2 = acc.resolveClaudeAccount(cfg, { account: requestedAccount2, command: 'claude' }, LEGACY_DIR);
  assert.equal(claudeAccount2.profile?.id, CUENTA2.id, 'and reverts to cuenta-2 — the human\'s exact bug, reproduced end to end');
});

test('a REAL profile id round-trips correctly too (not every outcome of this pipeline is "no profile")', () => {
  const cfg = { claudeProfiles: [CUENTA2, CUENTA3], defaultClaudeProfileId: CUENTA2.id };
  const r = roundTrip(cfg, CUENTA3.id);

  assert.equal(r.storedAccount, CUENTA3.id);
  assert.equal(r.spawnArg, CUENTA3.id);
  assert.equal(r.requestedAccount2, CUENTA3.id);
  assert.equal(r.claudeAccount2.profile?.id, CUENTA3.id, 'the real account survives the full round trip, not just the sentinel');
  assert.equal(r.claudeAccount2.explicitDefault, undefined);
});

test('zero-change guarantee: an agent that never named an account at all still lands on defaultClaudeProfileId after the round trip', () => {
  // firstRequestedAccount is undefined here — this is NOT the sentinel, it's "never touched",
  // the ordinary case every agent besides god/this feature was already in before t-2116.
  const cfg = { claudeProfiles: [CUENTA2], defaultClaudeProfileId: CUENTA2.id };
  const r = roundTrip(cfg, undefined);

  assert.equal(r.claudeAccount1.explicitDefault, undefined, 'never-touched is not the explicit sentinel');
  assert.equal(r.storedAccount, CUENTA2.id, 'with no warning, the registry records the profile actually in use');
  assert.equal(r.spawnArg, CUENTA2.id);
  assert.equal(r.requestedAccount2, CUENTA2.id);
  assert.equal(r.claudeAccount2.profile?.id, CUENTA2.id, 'lands on the configured default both times — unaffected by the sentinel machinery');
});
