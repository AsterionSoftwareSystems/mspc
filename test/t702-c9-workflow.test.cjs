const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

function load() {
  const file = path.join(__dirname, '../src/main/teamlink/workflow.ts');
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} }; Function('require', 'module', 'exports', '__dirname', js)(require, mod, mod.exports, path.dirname(file)); return mod.exports;
}
const { TeamWorkflowStore, decideRequestBase } = load();
const root = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c9-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const cap = { tokens: 100, usd: 10, wall_ms: 1000, bytes: 1000 };
const spend = (tokens, usd = 1, wall_ms = 10) => ({ tokens, usd, wall_ms });

test('C9: competing durable reservations cannot double-promise workflow balance', (t) => {
  const dir = root(t); const s = new TeamWorkflowStore(dir); s.create('w', cap);
  assert.equal(s.reserve('w', 'a', spend(60), { tokens: true, usd: true }).ok, true);
  assert.deepEqual(s.reserve('w', 'b', spend(60), { tokens: true, usd: true }), { ok: false, reason: 'budget-unavailable' });
  const restored = new TeamWorkflowStore(dir); assert.equal(restored.snapshot('w').reservations.a.status, 'reserved');
});

test('C9: overspend is clamped per dimension and recorded as a violation', (t) => {
  const s = new TeamWorkflowStore(root(t)); s.create('w', cap); s.reserve('w', 'c', spend(20, 2, 30), { tokens: true, usd: true });
  const result = s.settle('w', 'c', spend(50, 1, 40));
  assert.deepEqual({ charged: result.charged, violation: result.violation }, { charged: spend(20, 1, 30), violation: true });
  assert.deepEqual(result.account.remote_spend, spend(20, 1, 30));
});

test('C9: a late or locally rejected result still debits its reservation', (t) => {
  const s = new TeamWorkflowStore(root(t)); s.create('w', cap); s.reserve('w', 'late', spend(25), { tokens: true, usd: true });
  assert.equal(s.settle('w', 'late', spend(7)).ok, true);
  assert.equal(s.snapshot('w').remote_spend.tokens, 7);
});

test('C9: duplicate terminal response with a different message_id settles only once by correlation', (t) => {
  const s = new TeamWorkflowStore(root(t)); s.create('w', cap); s.reserve('w', 'same-correlation', spend(30), { tokens: true, usd: true });
  const first = s.settle('w', 'same-correlation', spend(9));
  const second = s.settle('w', 'same-correlation', spend(29));
  assert.equal(first.duplicate, false); assert.equal(second.duplicate, true);
  assert.equal(s.snapshot('w').remote_spend.tokens, 9);
});

test('C9: unavailable subscription quota differs from unmeasurable workflow spend', (t) => {
  const s = new TeamWorkflowStore(root(t)); s.create('w', cap);
  assert.deepEqual(s.reserve('w', 'unknown', spend(1), { tokens: false, usd: true }), { ok: false, reason: 'budget-unverifiable' });
  assert.equal(s.reserve('w', 'bounded', spend(1), { tokens: true, usd: true }).ok, true);
});

test('C9: invalid response accounting is visible and retains the active reservation', (t) => {
  const s = new TeamWorkflowStore(root(t)); s.create('w', cap); s.reserve('w', 'bad', spend(10), { tokens: true, usd: true });
  assert.deepEqual(s.settle('w', 'bad', { tokens: -1, usd: 0, wall_ms: 1 }), { ok: false, reason: 'invalid-spend' });
  assert.equal(s.snapshot('w').reservations.bad.status, 'reserved');
});

test('C9: branch-ahead base is accepted while absent and incompatible bases bounce specifically', () => {
  assert.deepEqual(decideRequestBase(true, true), { ok: true });
  assert.deepEqual(decideRequestBase(false, true), { ok: false, reason: 'base-commit-unknown' });
  assert.deepEqual(decideRequestBase(true, false), { ok: false, reason: 'base-incompatible' });
});

test('C9: foreign response cannot consume a bound reservation before the legitimate peer settles', (t) => {
  const s = new TeamWorkflowStore(root(t)); const binding = { peer_team_id: 'peer-a', project_id: 'project', destination_team_id: 'self' };
  s.reserve('w', 'bound', spend(10), { tokens: true, usd: true }, binding);
  assert.deepEqual(s.settle('w', 'bound', spend(0), { ...binding, peer_team_id: 'peer-b' }), { ok: false, reason: 'response-binding-mismatch' });
  const legitimate = s.settle('w', 'bound', spend(6), binding);
  assert.equal(legitimate.ok, true); assert.equal(legitimate.duplicate, false); assert.equal(s.snapshot('w').remote_spend.tokens, 6);
});

test('C9: unreadable ledger fails closed instead of resetting history to fresh allowance', (t) => {
  const dir = root(t); const s = new TeamWorkflowStore(dir); s.reserve('w', 'held', spend(10), { tokens: true, usd: true });
  const ledger = path.join(dir, 'team', 'workflow-state.json'); fs.rmSync(ledger); fs.mkdirSync(ledger);
  assert.throws(() => new TeamWorkflowStore(dir), /workflow ledger unreadable/);
});

test('C9: malformed ledger creates a durable freeze that survives later restarts', (t) => {
  const dir = root(t), team = path.join(dir, 'team'); fs.mkdirSync(team, { recursive: true });
  fs.writeFileSync(path.join(team, 'workflow-state.json'), '{truncated');
  assert.throws(() => new TeamWorkflowStore(dir), /malformed and blocked/);
  assert.equal(fs.existsSync(path.join(team, 'workflow-state.blocked')), true);
  assert.throws(() => new TeamWorkflowStore(dir), /blocked pending operator recovery/);
  const nested = root(t), nestedTeam = path.join(nested, 'team'); fs.mkdirSync(nestedTeam, { recursive: true });
  fs.writeFileSync(path.join(nestedTeam, 'workflow-state.json'), JSON.stringify({ version: 1, workflows: { w: { workflow_id: 'w', cap: {}, reservations: {} } } }));
  assert.throws(() => new TeamWorkflowStore(nested), /malformed and blocked/, 'nested-invalid authority freezes too');
  const failed = root(t), failedTeam = path.join(failed, 'team'); fs.mkdirSync(failedTeam, { recursive: true });
  const live = path.join(failedTeam, 'workflow-state.json'); fs.writeFileSync(live, '{truncated');
  fs.symlinkSync(path.join(failedTeam, 'missing-parent', 'marker'), path.join(failedTeam, 'workflow-state.blocked'));
  assert.throws(() => new TeamWorkflowStore(failed));
  assert.equal(fs.existsSync(live), true, 'failed marker write must preserve detectable malformed live ledger');
  assert.throws(() => new TeamWorkflowStore(failed), 'next restart cannot grant fresh allowance');
});
