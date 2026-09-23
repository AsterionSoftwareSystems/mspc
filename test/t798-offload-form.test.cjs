'use strict';

/**
 * t-798 — the operator's side of the outbound entry: what the dialog actually SENDS, which
 * machines it will offer, and which sentence a refusal gets.
 *
 * These three are the parts of the dialog that can be silently wrong — markup cannot send a
 * malformed budget to another machine, but a form that coerces an empty field to `0` can. They
 * live in `offloadForm.ts` rather than inside the component precisely so this file can drive the
 * REAL code (t-771: a guard a test cannot reach is asking for a seam) instead of re-creating a
 * React environment to get at them (t-778).
 *
 * The end-to-end property is asserted against the PRODUCTION main-side entry: a request built by
 * the form is handed to `describeOffload` itself, so the two halves cannot drift into disagreeing
 * about the shape they share.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { lines, offerablePeers, peerLabel, refusalKeys, buildProposeRequest } =
  loadTs('src/renderer/src/teams/offloadForm.ts');
const { describeOffload } = loadTs('src/main/teamlink/offloadRequest.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');
const { clearRootCommitCache } = loadTs('src/main/teamlink/projectId.ts');

const FACTS = { has_credentials: false, has_human_qa: false, requires_local_paths: false,
  is_release_cut: false, result_verifiable: true };

const FORM = (over = {}) => ({
  peerId: 'peer-dell', repo: '/repo', objective: ' Port the exporter ', output: ' A patch ',
  tools: 'node\ngit', boundaries: 'no network', acceptance: 'suite green', evidence: 'the diff',
  tokens: '50000', usd: '2', wallMinutes: '30', deadlineHours: '4', facts: FACTS, ...over
});

test('t-798: free text becomes lists with no blank or untrimmed entries', () => {
  assert.deepEqual(lines('node\n  git  \n\n\n  \nrg'), ['node', 'git', 'rg']);
  assert.deepEqual(lines(''), []);
  assert.deepEqual(lines('   \n  '), [], 'whitespace is not a boundary');
  assert.deepEqual(lines('one'), ['one']);
});

test('t-798: only a machine that CONSENTED to orchestration is offered', () => {
  const peers = [
    { team_id: 'a', codename: 'Clever Briefcase', orchestrationConsent: true },
    { team_id: 'b', codename: 'Quiet Stapler', orchestrationConsent: false },
    { team_id: 'c', team_name: 'Dell', orchestrationConsent: true },
    { team_id: 'd' }
  ];
  assert.deepEqual(offerablePeers(peers).map((p) => p.team_id), ['a', 'c']);
  assert.deepEqual(offerablePeers(undefined), [], 'no snapshot yet offers nothing');
  assert.deepEqual(offerablePeers([]), []);

  // The label falls back the whole way down, so a machine is never listed as blank.
  assert.equal(peerLabel(peers[0]), 'Clever Briefcase');
  assert.equal(peerLabel(peers[2]), 'Dell');
  assert.equal(peerLabel({ team_id: 'raw-id' }), 'raw-id');
});

test('t-798: every refusal gets its OWN sentence, with a named fallback', () => {
  // Ten distinct reasons, ten distinct keys — `base-undeterminable` ("your git is broken") must
  // not render as `repo-not-registered` ("register this repo first").
  const reasons = ['invalid-request', 'repo-not-registered', 'project-undeterminable',
    'base-undeterminable', 'not-self-contained', 'credentials', 'human-qa', 'local-paths',
    'release-cut', 'unverifiable-result'];
  const keys = reasons.map((r) => refusalKeys(r)[0]);
  assert.equal(new Set(keys).size, reasons.length, 'no two reasons share a sentence');
  for (const r of reasons) assert.equal(refusalKeys(r)[0], `teams.offload.refused.${r}`);

  // Every one of them exists in English — a key that resolves to nothing is a blank dialog.
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  for (const r of [...reasons, 'unknown']) {
    assert.equal(typeof en.teams.offload.refused[r], 'string', `en is missing teams.offload.refused.${r}`);
    assert.ok(en.teams.offload.refused[r].length > 0, r);
  }

  // main can also answer with a raw exception message from the store; it still lands somewhere.
  assert.deepEqual(refusalKeys('proposal revision/digest mismatch'),
    ['teams.offload.refused.proposal revision/digest mismatch', 'teams.offload.refused.unknown']);
});

test('t-798: the form trims, splits, and converts units — and does NOT invent a budget', () => {
  const req = buildProposeRequest('t-123', FORM());
  assert.equal(req.card_id, 't-123');
  assert.equal(req.description.objective, 'Port the exporter', 'trimmed');
  assert.equal(req.description.output, 'A patch');
  assert.deepEqual(req.description.tools, ['node', 'git']);
  assert.deepEqual(req.required_capabilities, ['node', 'git'], 'the tools ARE the capabilities — one list, not two that can disagree');
  assert.deepEqual(req.remote_budget_ceiling, { tokens: 50000, usd: 2, wall_ms: 30 * 60_000 });
  assert.equal(req.deadline_ms, 4 * 3_600_000);

  // A field left empty stays NaN rather than becoming a silent 0: `describeOffload` refuses a
  // non-finite budget, where a defaulted zero would propose a real task with a ceiling the
  // operator never chose.
  const blank = buildProposeRequest('t-123', FORM({ tokens: '', usd: 'abc' }));
  assert.ok(Number.isNaN(blank.remote_budget_ceiling.tokens), 'empty is not zero');
  assert.ok(Number.isNaN(blank.remote_budget_ceiling.usd), 'nonsense is not zero');
});

test('t-798: what the form builds is what the main-side entry accepts, end to end', () => {
  clearRootCommitCache();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't798-form-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (args) => assert.equal(spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env }).status, 0, args.join(' '));
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one');
  git(['add', '-A']); git(['commit', '-q', '-m', 'root']);

  const request = buildProposeRequest('t-123', FORM({ repo }));
  const described = describeOffload({ git: realGit }, request, request.facts, [repo]);
  assert.equal(described.ok, true, `the main entry accepted the form's own payload: ${JSON.stringify(described)}`);
  assert.deepEqual(described.fields.card.tools, ['node', 'git']);
  assert.equal(described.fields.card.objective, 'Port the exporter');

  // And the negative control: the same payload with an empty budget field is refused, not defaulted.
  const bad = buildProposeRequest('t-123', FORM({ repo, tokens: '' }));
  assert.deepEqual(describeOffload({ git: realGit }, bad, bad.facts, [repo]),
    { ok: false, reason: 'invalid-request' });
});
