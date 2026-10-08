'use strict';

/**
 * t-798 — the OUTBOUND entry point: a card can now leave.
 *
 * Jim's DoD audit (t-795) found `propose()` with no caller outside tests, so no proposal ever
 * existed, `beforeQueue` always returned null, and outbound was dark because nothing knocked.
 * These tests pin the knock — and, more importantly, the four properties that make the knock safe.
 *
 * WHAT IS REAL HERE, AND WHY. `project_id` is god's root-commit contract, and the whole reason
 * for that contract is that TWO MACHINES MUST DERIVE THE SAME KEY FROM DIFFERENT CLONES. That is
 * not provable against a stubbed git, so these tests build REAL git repositories with
 * `git init`/`git commit`, clone one to a second path, and assert the two mint the same
 * `project_id`. A fake that returns a canned OID would pass whatever the contract said.
 * Likewise the `team_task` body is fed to the PRODUCTION parser (`parseTaskRouteMetadata`) rather
 * than a re-created one — t-778: a harness that rebuilds the environment of the code under test
 * goes stale without ever failing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { describeOffload, offloadFactsFor, isOpenAsk, machineMeasurable, liveMachineMeasurable,
  MEASURABLE_SAMPLE_MAX_AGE_MS, dispatchRefusalReason, dispatchLanded, teamTaskBody, proposalIdFor,
  workflowIdForCard } = loadTs('src/main/teamlink/offloadRequest.ts');
const { outboundTaskAllowed } = loadTs('src/main/teamlink/taskWire.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');
const { clearRootCommitCache, rootCommitOf } = loadTs('src/main/teamlink/projectId.ts');
const { parseTaskRouteMetadata } = loadTs('src/main/teamlink/taskWire.ts');
const { proposalDigest, TeamOffloadStore, classifyOffload } = loadTs('src/main/teamlink/offload.ts');

const DEPS = { git: realGit };
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't798', GIT_AUTHOR_EMAIL: 't@798',
  GIT_COMMITTER_NAME: 't798', GIT_COMMITTER_EMAIL: 't@798', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** A real repository with two commits, so HEAD and the root commit are genuinely different. */
function makeRepo(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t798-${label}-`));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'root']);
  fs.writeFileSync(path.join(dir, 'b.txt'), 'two');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'second']);
  return dir;
}

const DESCRIPTION = () => ({
  objective: 'Port the CSV exporter to the new column set',
  output: 'A patch on top of the base commit, with tests',
  tools: ['node', 'git'],
  boundaries: ['do not touch src/main', 'no network'],
  acceptance_criteria: ['the suite is green', 'the new columns appear in the export'],
  expected_evidence: ['test output', 'the diff']
});

const REQUEST = (repo, over = {}) => ({
  card_id: 't-123', destination_team_id: 'peer-dell', repo_path: repo,
  description: DESCRIPTION(), required_capabilities: ['node'],
  remote_budget_ceiling: { tokens: 50_000, usd: 2, wall_ms: 600_000 },
  deadline_ms: 3_600_000, ...over
});

const FACTS = (over = {}) => ({ has_credentials: false, has_human_qa: false, requires_local_paths: false,
  is_release_cut: false, result_verifiable: true, ...over });

test.beforeEach(() => clearRootCommitCache());

test('t-798: project_id is the ROOT COMMIT, and two clones at different paths mint the SAME one', () => {
  const a = makeRepo('a');
  // A genuinely different working path, which is exactly what the contract exists to survive.
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't798-clone-'));
  const into = path.join(b, 'renamed-on-purpose');
  assert.equal(spawnSync('git', ['clone', '-q', a, into], { encoding: 'utf8', env: GIT_ENV }).status, 0, 'clone');

  const fromA = describeOffload(DEPS, REQUEST(a), FACTS(), [a]);
  clearRootCommitCache();
  const fromB = describeOffload(DEPS, REQUEST(into), FACTS(), [into]);
  assert.equal(fromA.ok, true, JSON.stringify(fromA));
  assert.equal(fromB.ok, true, JSON.stringify(fromB));

  const root = git(a, ['rev-list', '--max-parents=0', 'HEAD']);
  assert.equal(fromA.fields.project_id, root, 'A mints the root commit');
  assert.equal(fromB.fields.project_id, root, 'the clone at another path mints the SAME key');
  // The control that makes the above mean something: the root is NOT simply HEAD.
  assert.notEqual(root, git(a, ['rev-parse', 'HEAD']), 'the repo really has two commits');
  assert.equal(fromA.fields.base_commit, git(a, ['rev-parse', 'HEAD']), 'base_commit is HEAD');
});

test('t-798: a repo that is not registered is refused HERE, where the operator is standing', () => {
  const repo = makeRepo('unreg');
  const other = makeRepo('other');
  // Positive control first: registered mints fine.
  assert.equal(describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]).ok, true, 'control: registered');
  assert.deepEqual(describeOffload(DEPS, REQUEST(repo), FACTS(), [other]),
    { ok: false, reason: 'repo-not-registered' });
  assert.deepEqual(describeOffload(DEPS, REQUEST(repo), FACTS(), []),
    { ok: false, reason: 'repo-not-registered' }, 'an empty register resolves nothing');
});

test('t-798: git that cannot answer is UNDETERMINABLE, never a mint', () => {
  // Produced, not stubbed: a real directory that is really not a repository.
  const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 't798-bare-'));
  assert.deepEqual(describeOffload(DEPS, REQUEST(notARepo), FACTS(), [notARepo]),
    { ok: false, reason: 'project-undeterminable' });

  // And a repo with no commits at all: git answers, but there is no root to name.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 't798-empty-'));
  git(empty, ['init', '-q', '-b', 'main']);
  assert.deepEqual(describeOffload(DEPS, REQUEST(empty), FACTS(), [empty]),
    { ok: false, reason: 'project-undeterminable' });
});

/**
 * The base check is NOT reachable through an unborn repository — there the ROOT commit fails first
 * and the answer is `project-undeterminable`. A mutant that deleted the base check survived for
 * exactly that reason, so this pins the one path that does reach it.
 *
 * The path narrowed while this card was in flight, and the narrowing is worth recording. My first
 * version reached it through the cache: `rootCommitOf` cached per PATH, so a repo whose HEAD
 * stopped resolving after a successful describe still had a project_id and no base. Ryan's M4
 * round on t-776 then keyed that cache on (path, HEAD, shallowness) — correctly: `git fetch
 * --unshallow` deepens a clone WITHOUT moving HEAD, and the roots reachable from that same HEAD
 * change, so the old key served an identity the peer no longer computes. The consequence here is
 * that `rootCommitOf` now needs `rev-parse HEAD` to succeed BEFORE it will even consult the cache,
 * and my old premise — a cached project with an unresolvable HEAD — became impossible.
 *
 * What remains reachable is the RACE, and it is a real one rather than a contrivance:
 * `describeOffload` reads the project and then the base, so HEAD can stop resolving BETWEEN those
 * two reads — a concurrent `git checkout`, a branch deleted under the repo, a detached HEAD moved
 * by another process. This drives that through the module's OWN deps seam (the parameter
 * production passes `realGit` to), delegating to real git for everything except the second
 * `rev-parse HEAD`. Nothing about git's behaviour is re-created: only the moment of the race is.
 */
test('t-798: HEAD that stops resolving between the project read and the base read is BASE-undeterminable', () => {
  const repo = makeRepo('head');
  assert.equal(describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]).ok, true, 'control: it mints while HEAD resolves');

  // Real git throughout, except that HEAD stops answering ONCE THE PROJECT HAS BEEN READ. The
  // trigger is the root-commit walk itself (`rev-list --max-parents=0`), which is the project read
  // on any version of projectId.ts — so this states the race rather than a particular call order,
  // and does not go stale the next time that module's cache key is revised.
  let projectRead = false;
  let refusedHead = 0;
  const racing = {
    git(path, args) {
      if (projectRead && args[0] === 'rev-parse' && args[1] === 'HEAD') { refusedHead++; return { status: 128, stdout: '' }; }
      const run = realGit(path, args);
      if (args[0] === 'rev-list' && args.includes('--max-parents=0')) projectRead = true;
      return run;
    }
  };
  clearRootCommitCache();
  const got = describeOffload(racing, REQUEST(repo), FACTS(), [repo]);
  assert.ok(projectRead, 'precondition: the project really was read');
  assert.equal(refusedHead, 1, 'precondition: the base read really did ask for HEAD afterwards');
  assert.deepEqual(got, { ok: false, reason: 'base-undeterminable' },
    'the project was known, the base was not — and the two refusals stay distinguishable');
});

test('t-798: an empty or vacuous description is REFUSED — never a proposal nobody specified', () => {
  const repo = makeRepo('desc');
  const blank = { objective: '', output: '', tools: [], boundaries: [], acceptance_criteria: [], expected_evidence: [] };
  assert.deepEqual(describeOffload(DEPS, REQUEST(repo, { description: blank }), FACTS(), [repo]),
    { ok: false, reason: 'not-self-contained' });

  // Described work, but with nothing that could say whether it came back right.
  const unverifiable = { ...DESCRIPTION(), acceptance_criteria: [], expected_evidence: [] };
  assert.deepEqual(describeOffload(DEPS, REQUEST(repo, { description: unverifiable }), FACTS(), [repo]),
    { ok: false, reason: 'unverifiable-result' });
});

test('t-798: every classifier refusal passes through UNDER ITS OWN NAME', () => {
  const repo = makeRepo('facts');
  const cases = [
    ['has_credentials', 'credentials'],
    ['has_human_qa', 'human-qa'],
    ['requires_local_paths', 'local-paths'],
    ['is_release_cut', 'release-cut'],
    // t-2006 (Kelly's hardening): the ledger's own fact, so it refuses ahead of the operator's.
    ['is_done', 'card-done']
  ];
  for (const [fact, reason] of cases) {
    assert.deepEqual(describeOffload(DEPS, REQUEST(repo), FACTS({ [fact]: true }), [repo]),
      { ok: false, reason }, fact);
  }
  assert.deepEqual(describeOffload(DEPS, REQUEST(repo), FACTS({ result_verifiable: false }), [repo]),
    { ok: false, reason: 'unverifiable-result' });
  // The control: with none of them set, the same request mints.
  assert.equal(describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]).ok, true);
});

/**
 * R2 (Jim N2). My first predicate was `!('a' in entry)`, which disagreed with the floor's own
 * `openQuestion` twice. One way was harmless: a DISMISSED ask blocked offload here while ASK ME
 * treats it as resolved — stricter, and stricter is safe. The other pointed the WRONG WAY: an
 * entry with `a: ''` read as ANSWERED here and as OPEN on the ASK ME board, so a card the floor
 * was still showing as waiting on the human could have been shipped to another machine.
 */
test('t-798: "waiting on the human" is the floor\'s predicate, including the two it used to disagree on', () => {
  // The case that pointed the wrong way: a malformed empty answer.
  assert.equal(isOpenAsk({ q: 'which columns?', a: '' }), true, 'a:"" is still an OPEN ask, as ASK ME shows it');
  // The case that was merely stricter, kept: a dismissed ask is resolved.
  assert.equal(isOpenAsk({ q: 'which columns?', dismissedAt: '2026-09-23T00:00:00Z' }), false, 'dismissed counts as resolved');
  assert.equal(isOpenAsk({ q: 'which columns?' }), true, 'no answer, not dismissed → open');
  assert.equal(isOpenAsk({ q: 'which columns?', a: 'all of them' }), false, 'answered → closed');
  // An entry with no question is not an ask at all — the floor requires `typeof q === 'string'`.
  assert.equal(isOpenAsk({ a: '' }), false);

  // god's delta: reverting only the CALL SITE (offloadFactsFor's `asks.some(isOpenAsk)`) to the old
  // inline `!('a' in e)` predicate survived every test here — because nothing sent an `a: ''` ask
  // THROUGH offloadFactsFor. Testing a predicate is not testing that the predicate is the one being
  // called. `a: ''` is the whole difference between the two: present-but-empty is how ASK ME stores
  // a question nobody has answered, and the old predicate read it as answered.
  assert.equal(offloadFactsFor({ has_human_qa: false }, { humanQA: [{ q: 'which columns?', a: '' }] }).has_human_qa, true,
    'an EMPTY answer reaching the real call site must still count as waiting on the human');
  assert.equal(offloadFactsFor({ has_human_qa: false }, { humanQA: [{ q: 'x', a: 'done' }] }).has_human_qa, false,
    'and an answered ask must not — or the fact would be stuck on for every card that ever asked');
  for (const junk of [null, undefined, 'string', 42, []]) assert.equal(isOpenAsk(junk), false, String(junk));

  // t-2006: this used to pin the floor's predicate by a SOURCE REGEX, with its own honest limit
  // noted ("it proves the expression is still spelled that way, not that it behaves that way").
  // Both sides now import shared/humanQA, so the check becomes an IDENTITY — strictly stronger
  // than the regex it replaces: not "spelled the same" but "is the same function", which no
  // re-spelling can fake and no drift can survive.
  const H = loadTs('src/shared/humanQA.ts');
  assert.equal(isOpenAsk, H.isOpenAskEntry, 'the offload gate IS the floor rule, not a copy of it');
  // The renderer twin still lives in a .tsx that cannot be required here (JSX), so it is pinned by
  // source — but now on the DELEGATION, which is one line and cannot silently diverge in behaviour
  // the way an inlined three-clause expression could.
  const floor = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/TasksKanban.tsx'), 'utf8');
  assert.match(floor, /import \{ openAskOf \} from '@shared\/humanQA'/, 'the board imports the shared rule');
  assert.match(floor, /export function openQuestion[\s\S]*?return openAskOf<HumanQA>\(t\);/,
    'and delegates to it rather than restating the predicate');
});

test('t-798: an unanswered human ask on the card beats a renderer that says otherwise', () => {
  // The renderer asserts false; the ledger says there is an open ask. Strict wins.
  const open = offloadFactsFor({ has_human_qa: false, result_verifiable: true }, { humanQA: [{ q: 'which columns?', askedAt: 'x' }] });
  assert.equal(open.has_human_qa, true, 'an entry with no `a` is an OPEN ask');

  // Answered asks are history, not a block — the positive control for the guard above.
  const answered = offloadFactsFor({ has_human_qa: false, result_verifiable: true }, { humanQA: [{ q: 'which columns?', askedAt: 'x', a: 'all of them' }] });
  assert.equal(answered.has_human_qa, false, 'an answered ask does not block forever');

  assert.equal(offloadFactsFor({ has_human_qa: false }, null).has_human_qa, false, 'no card, no ask');
  assert.equal(offloadFactsFor({ has_human_qa: true }, null).has_human_qa, true, 'the renderer can still be STRICTER');
  // Every other fact is the operator's, and defaults to the safe value when absent. The exception
  // is t-2006's `is_done`, which is the ledger's like `has_human_qa`: with no card there is no
  // done card, so it is false here too. Kept as an exact shape on purpose — a fact appearing in
  // the facts the gate reads is something this test should make someone look at.
  assert.deepEqual(offloadFactsFor(undefined, null),
    { has_credentials: false, has_human_qa: false, requires_local_paths: false, is_release_cut: false, result_verifiable: false, is_done: false });
});

test('t-798: re-proposing the same card to the same peer is a REVISION, so an old approval cannot carry', () => {
  const repo = makeRepo('rev');
  const id = proposalIdFor('t-123', 'peer-dell');
  assert.equal(id, proposalIdFor('t-123', 'peer-dell'), 'stable per (card, peer)');
  assert.notEqual(id, proposalIdFor('t-123', 'peer-other'), 'a different peer is a different proposal');
  assert.notEqual(id, proposalIdFor('t-124', 'peer-dell'), 'a different card is a different proposal');
  assert.equal(workflowIdForCard('t-123'), 'offload:t-123');

  const hive = fs.mkdtempSync(path.join(os.tmpdir(), 't798-store-'));
  const store = new TeamOffloadStore(hive);
  const first = describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]);
  const p1 = store.propose(first.proposal_id, first.fields, 'manual', 'r1', { ok: true });

  // The operator rewords the objective and proposes again: same id, revision 2, new digest.
  const reworded = describeOffload(DEPS, REQUEST(repo, { description: { ...DESCRIPTION(), objective: 'Something else entirely' } }), FACTS(), [repo]);
  assert.equal(reworded.proposal_id, first.proposal_id, 'the same proposal, revised');
  const p2 = store.propose(reworded.proposal_id, reworded.fields, 'manual', 'r2', { ok: true });
  assert.equal(p2.revision, p1.revision + 1);
  assert.notEqual(p2.digest, p1.digest, 'the digest moved with the wording');
  // The approval the operator gave to the OLD wording is refused against the new one.
  assert.throws(() => store.approve(p2.proposal_id, p1.revision, p1.digest), /revision\/digest mismatch/);
  assert.equal(store.approve(p2.proposal_id, p2.revision, p2.digest).state, 'approved');
});

test('t-798: the team_task body is what the PRODUCTION route parser accepts, field for field', () => {
  const repo = makeRepo('body');
  const described = describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]);
  assert.equal(described.ok, true);

  const parsed = parseTaskRouteMetadata({ id: 'm1', body: teamTaskBody(described.fields, described.proposal_id) });
  assert.ok(parsed, 'the production parser accepts the body we build');
  assert.equal(parsed.correlation_id, described.proposal_id, 'the seam looks the proposal up by exactly this');
  assert.equal(parsed.project_id, described.fields.project_id);
  assert.equal(parsed.base_commit, described.fields.base_commit);
  assert.equal(parsed.workflow_id, described.fields.workflow_id);
  assert.deepEqual(parsed.card, described.fields.card);
  assert.deepEqual(parsed.verification, described.fields.verification);
  assert.deepEqual(parsed.remote_budget_ceiling, described.fields.remote_budget_ceiling);

  // The property the seam actually depends on: the digest taken over the parsed metadata is the
  // digest the store holds. If the body dropped or reordered a field, beforeQueue would silently
  // find a mismatch and refuse — the failure mode this test exists to make loud.
  const hive = fs.mkdtempSync(path.join(os.tmpdir(), 't798-digest-'));
  const stored = new TeamOffloadStore(hive).propose(described.proposal_id, described.fields, 'manual', 'r', { ok: true });
  const fromWire = proposalDigest({
    workflow_id: parsed.workflow_id, card_id: described.fields.card_id,
    destination_team_id: described.fields.destination_team_id, required_capabilities: parsed.required_capabilities,
    project_id: parsed.project_id, base_commit: parsed.base_commit,
    remote_budget_ceiling: parsed.remote_budget_ceiling, deadline_ms: parsed.deadline_ms,
    card: parsed.card, verification: parsed.verification
  }, stored.revision);
  assert.equal(fromWire, stored.digest, 'what travels digests to what was approved');
});

test('t-798: a malformed request is refused before git is ever consulted', () => {
  const exploding = { git: () => { throw new Error('git must not run for a malformed request'); } };
  const repo = '/nowhere';
  for (const bad of [
    null, {}, REQUEST(repo, { card_id: '' }), REQUEST(repo, { destination_team_id: '  ' }),
    REQUEST(repo, { repo_path: '' }), REQUEST(repo, { description: null }),
    REQUEST(repo, { required_capabilities: ['ok', ''] }),
    REQUEST(repo, { remote_budget_ceiling: { tokens: 1, usd: 1 } }),
    REQUEST(repo, { remote_budget_ceiling: { tokens: -1, usd: 1, wall_ms: 1 } }),
    REQUEST(repo, { deadline_ms: 0 }), REQUEST(repo, { deadline_ms: 1.5 })
  ]) {
    assert.deepEqual(describeOffload(exploding, bad, FACTS(), [repo]),
      { ok: false, reason: 'invalid-request' }, JSON.stringify(bad));
  }
});

test('t-798: classifyOffload still refuses what it always refused (the seam did not relax it)', () => {
  // Guards the premise of every pass-through above: describeOffload delegates, it does not
  // re-implement. If it ever grew its own opinion, this control and the ones above disagree.
  const repo = makeRepo('delegate');
  const described = describeOffload(DEPS, REQUEST(repo), FACTS(), [repo]);
  assert.deepEqual(classifyOffload(described.fields, FACTS()), { ok: true });
  assert.deepEqual(classifyOffload(described.fields, FACTS({ has_credentials: true })), { ok: false, reason: 'credentials' });
});

/**
 * `measurable()` was the literal `{ tokens: false, usd: false }` — the outbound mirror of the two
 * constants t-776 removed inbound, and the reason outbound could not be enabled by ANY
 * configuration. These pin the replacement, and above all Stanley's trap (t-797): on the Codex
 * usage path `usd: 0` means UNKNOWN, not free. Reading that zero as a real cost is how a machine
 * that cannot price work starts sending it, with the remote budget ceiling as decoration.
 */
test('t-798: a machine with no usable cost basis cannot send — a Codex zero is UNKNOWN, not free', () => {
  // The shape the Codex path produces once `costBasis === 'none'` is mapped: tokens, no dollars.
  assert.deepEqual(machineMeasurable([{ tokens: 120_000, usd: null }]), { tokens: false, usd: false });
  // And the whole point: outbound stays shut for it.
  const shut = machineMeasurable([{ tokens: 120_000, usd: null }]);
  assert.equal(outboundTaskAllowed({ stopped: false, peerConsent: true, selfRole: 'orchestrator', measurable: shut }), false);

  // Positive control: one fully accountable sample opens it.
  const open = machineMeasurable([{ tokens: 120_000, usd: 4.2 }]);
  assert.deepEqual(open, { tokens: true, usd: true });
  assert.equal(outboundTaskAllowed({ stopped: false, peerConsent: true, selfRole: 'orchestrator', measurable: open }), true);

  // A GENUINE zero is a reading, not an absence — the distinction Stanley's nullable field exists for.
  assert.deepEqual(machineMeasurable([{ tokens: 0, usd: 0 }]), { tokens: true, usd: true });
});

test('t-798: measurability is never assembled from two different agents', () => {
  // Tokens from one agent and dollars from another do NOT make a machine that can price a task:
  // no single sample ever proved it. This is the field-wise OR that would have been wrong.
  assert.deepEqual(machineMeasurable([{ tokens: 99, usd: null }, { tokens: null, usd: 3 }]),
    { tokens: false, usd: false });

  // One fully accountable agent among unaccountable ones is enough, and one unaccountable agent
  // does NOT switch the machine off — the AND that would have been wrong the other way.
  assert.deepEqual(machineMeasurable([{ tokens: 99, usd: null }, { tokens: 10, usd: 1 }, null]),
    { tokens: true, usd: true });

  // No agents, no samples, no claim.
  assert.deepEqual(machineMeasurable([]), { tokens: false, usd: false });
  assert.deepEqual(machineMeasurable([null, null]), { tokens: false, usd: false });
  // Non-finite readings are not readings.
  assert.deepEqual(machineMeasurable([{ tokens: NaN, usd: 1 }, { tokens: 1, usd: Infinity }]),
    { tokens: false, usd: false });
});

/**
 * R2 (Jim N1). The first cut walked EVERY registry entry and never looked at a sample's age, so a
 * machine could be "measurable" on the strength of one long-archived agent's transcript from weeks
 * ago. The comment claimed "an agent HERE, NOW can account for this"; the code only showed that
 * one once did. These pin the gap between those two sentences.
 */
test('t-798: a dead agent\'s leftovers do not vouch for this machine', () => {
  const now = 1_700_000_000_000;
  const good = { tokens: 100, usd: 1, ts: now - 60_000 };

  // Control: one live, fresh, fully accountable agent opens it.
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: good }], now), { tokens: true, usd: true });

  // The same agent, archived: it no longer speaks for the machine.
  assert.deepEqual(liveMachineMeasurable([{ archived: true, sample: good }], now), { tokens: false, usd: false });

  // The same reading, from weeks ago.
  const stale = { tokens: 100, usd: 1, ts: now - MEASURABLE_SAMPLE_MAX_AGE_MS - 1 };
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: stale }], now), { tokens: false, usd: false });
  // Exactly at the boundary still counts — the cutoff is "older than", not "as old as".
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: { tokens: 100, usd: 1, ts: now - MEASURABLE_SAMPLE_MAX_AGE_MS } }], now),
    { tokens: true, usd: true });

  // An UNDATED reading is refused rather than trusted: the whole point of deriving this from a
  // sample is that the evidence is real, and an undated one cannot be shown to be recent.
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: { tokens: 100, usd: 1 } }], now), { tokens: false, usd: false });
  // And a reading from the FUTURE is a clock nobody can vouch for.
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: { tokens: 100, usd: 1, ts: now + 60_000 } }], now),
    { tokens: false, usd: false });

  // One live fresh agent among archived and stale ones is still enough — the OR survives N1.
  assert.deepEqual(liveMachineMeasurable([
    { archived: true, sample: good }, { archived: false, sample: stale }, { archived: false, sample: good }
  ], now), { tokens: true, usd: true });

  assert.deepEqual(liveMachineMeasurable([], now), { tokens: false, usd: false });
  assert.deepEqual(liveMachineMeasurable([{ archived: false, sample: null }], now), { tokens: false, usd: false });
});

/**
 * R2, Jim's REQUIRED change. Approving used to flip the state, send the hive message and answer
 * `{ok:true}` without looking. When the seam refused, `michael@<team>` matched no registry id, so
 * the message ended as delivered-to-nobody with a notify to `'teams'` — a pseudo-sender with no
 * inbox that no human reads. The operator saw "approved", the proposal sat `approved` forever, and
 * nothing said why: the t-770 shape inside the entry point this card adds.
 */
test('t-798: an approval the seam refused is NOT reported as dispatched', () => {
  // god's delta on R2: this used to be `wasDispatched(state)`, reading `queued` as "the signed
  // bytes are durably enqueued". FALSE — `beforeDispatch` sets `queued` at the TOP of the seam, so
  // a refusal after it (a ceiling above the $5 workflow cap, a duplicate correlation, a signing or
  // enqueue throw) leaves exactly this: state `queued`, outbox EMPTY. The old helper called that a
  // dispatch. The question is now asked of the outbox, which is the durable record of what left.
  const envelope = (correlation_id, type = 'task_request') => ({ envelope: { type, correlation_id } });
  const queued = { state: 'queued', dispatched_at: null };

  assert.equal(dispatchLanded({ proposal: queued, outbox: [], proposalId: 'p-1' }), false,
    'THE CASE: queued with an empty outbox is a refusal the seam has already recorded as a try');
  assert.equal(dispatchLanded({ proposal: queued, outbox: [envelope('p-1')], proposalId: 'p-1' }), true,
    'and the same state IS a dispatch once the signed envelope is actually there');

  // The envelope has to be OURS. Another proposal's dispatch is not evidence for this one.
  assert.equal(dispatchLanded({ proposal: queued, outbox: [envelope('p-2')], proposalId: 'p-1' }), false);
  assert.equal(dispatchLanded({ proposal: queued, outbox: [envelope('p-1', 'task_response')], proposalId: 'p-1' }), false,
    'and it has to be the outbound request, not some other envelope that shares the correlation');

  // A drain that already completed removes the envelope from the outbox and stamps the proposal.
  // Without this, a success would be reported as a refusal the moment the drain won the race.
  assert.equal(dispatchLanded({ proposal: { state: 'accepted', dispatched_at: 17 }, outbox: [], proposalId: 'p-1' }), true);

  // Still `approved` means nothing left. A vanished proposal is not a success either.
  assert.equal(dispatchLanded({ proposal: { state: 'approved', dispatched_at: null }, outbox: [], proposalId: 'p-1' }), false,
    'the state the seam leaves behind when it refuses before beforeQueue');
  assert.equal(dispatchLanded({ proposal: null, outbox: [envelope('p-1')], proposalId: 'p-1' }), false,
    'a proposal that is not there did not dispatch, whatever the outbox holds');
  assert.equal(dispatchLanded({ proposal: undefined, outbox: [], proposalId: 'p-1' }), false);
});

test('t-798: the undispatched reason names the FIRST gate that would refuse, and admits when it cannot', () => {
  const ok = { emergencyStop: false, peerComm: true, remoteTaskOut: true,
    measurable: { tokens: true, usd: true }, peerConsent: true };

  // god's delta: every visible gate is correct and the seam still refused. That is the $5 workflow
  // cap against a larger approved ceiling, and it used to print "the reason is not known here" —
  // sending the operator to re-check switches that were never the problem.
  assert.equal(dispatchRefusalReason({ ...ok, budgetReserved: false }), 'budget-unavailable');
  assert.equal(dispatchRefusalReason({ ...ok, budgetReserved: true }), 'unknown',
    'a reservation that IS held means the refusal came from somewhere else — do not name a budget');
  assert.equal(dispatchRefusalReason({ ...ok }), 'unknown',
    'and "we could not look" is NOT "there is no reservation": undefined must not print a budget refusal');
  assert.equal(dispatchRefusalReason({ ...ok, emergencyStop: true, budgetReserved: false }), 'emergency-stop',
    'a visible gate still wins — it is the one the operator can act on');

  // The one Jim asked for by name: measurability false must not answer a bare ok.
  assert.equal(dispatchRefusalReason({ ...ok, measurable: { tokens: false, usd: false } }), 'not-measurable');
  assert.equal(dispatchRefusalReason({ ...ok, measurable: { tokens: true, usd: false } }), 'not-measurable',
    'tokens without a cost basis is still unpriceable — the Codex machine');

  assert.equal(dispatchRefusalReason({ ...ok, emergencyStop: true }), 'emergency-stop');
  assert.equal(dispatchRefusalReason({ ...ok, peerComm: false }), 'peer-communication-off');
  assert.equal(dispatchRefusalReason({ ...ok, remoteTaskOut: false }), 'outbound-off');
  assert.equal(dispatchRefusalReason({ ...ok, peerConsent: false }), 'peer-consent-revoked');

  // Order matters: with several gates shut, the operator is sent to the one the seam hits first.
  assert.equal(dispatchRefusalReason({ emergencyStop: true, peerComm: false, remoteTaskOut: false,
    measurable: { tokens: false, usd: false }, peerConsent: false }), 'emergency-stop');

  // And when every local gate is open, it says so rather than inventing a plausible reason.
  assert.equal(dispatchRefusalReason(ok), 'unknown');

  // Every reason has a sentence in English — a key that resolves to nothing is a blank alert.
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  for (const reason of ['emergency-stop', 'peer-communication-off', 'outbound-off', 'not-measurable',
    'peer-consent-revoked', 'unknown']) {
    assert.equal(typeof en.teams.offload.undispatched[reason], 'string', `missing teams.offload.undispatched.${reason}`);
  }
  assert.match(en.teams.offload.notDispatched, /\{\{reason\}\}/, 'the sentence carries the reason');
});
