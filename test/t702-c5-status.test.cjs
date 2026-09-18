'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const S = loadTs('src/main/teamlink/status.ts');
const E = loadTs('src/main/teamlink/envelope.ts');
const { TeamLink } = loadTs('src/main/teamlink/teamlink.ts');

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c5-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function payload(overrides = {}) {
  return {
    snapshot_seq: 1,
    measured_at: 1_000,
    inventory: {
      agents: [
        { agent_label: 'Angela', skills: ['review'], provider: 'claude', plan_tier: 'Max 20x', account_slot: 'slot-a', accepting: true },
        { agent_label: 'Dwight', skills: ['test'], provider: 'claude', plan_tier: 'Max 20x', account_slot: 'slot-a', accepting: true },
        { agent_label: 'Toby', skills: ['code'], provider: 'codex', plan_tier: 'Plus', account_slot: 'slot-b', accepting: false }
      ],
      accounts: [
        { account_slot: 'slot-a', provider: 'claude', plan_tier: 'Max 20x', quota: { kind: 'measured', five_hour_used_pct: 25, weekly_used_pct: 40, resets_at: 2_000 } },
        { account_slot: 'slot-b', provider: 'codex', plan_tier: 'Plus', quota: { kind: 'unavailable' } }
      ]
    },
    resources: { ram_free_pct: 60, disk_free_pct: 70, cpu_used_pct: 20 },
    projects: [{ project_id: 'msp-company', advertised_head: 'abcdef1234567' }],
    ...overrides
  };
}

test('C5: inventory distinguishes accounts from agents sharing one opaque slot', () => {
  const value = payload();
  assert.equal(S.validateStatusPayload(value), true);
  assert.equal(value.inventory.agents.length, 3);
  assert.equal(new Set(value.inventory.agents.map((agent) => agent.account_slot)).size, 2,
    'two agents on slot-a are one account/quota, while slot-b is a second account');
  assert.equal(value.inventory.accounts.length, 2);

  const missingSlot = structuredClone(value);
  missingSlot.inventory.agents[0].account_slot = 'slot-private';
  assert.equal(S.validateStatusPayload(missingSlot), false, 'every agent must reference a disclosed opaque account slot');
});

test('C5: local private account keys collapse to opaque slots and accepting is caller-derived', () => {
  const facts = [
    { accountKey: 'private-profile@example.com', agent_label: 'Angela', skills: ['review'], provider: 'claude', plan_tier: 'Max 20x', accepting: true, quota: { kind: 'measured', five_hour_used_pct: 10 } },
    { accountKey: 'private-profile@example.com', agent_label: 'Dwight', skills: ['test'], provider: 'claude', plan_tier: 'Max 20x', accepting: false, quota: { kind: 'measured', five_hour_used_pct: 10 } },
    { accountKey: '/home/user/.codex', agent_label: 'Toby', skills: ['code'], provider: 'codex', plan_tier: 'Plus', accepting: true, quota: { kind: 'unavailable' } }
  ];
  const built = S.buildLocalStatusPayload(1, 100, facts);
  assert.ok(built);
  assert.equal(built.inventory.accounts.length, 2);
  assert.equal(built.inventory.agents[0].account_slot, built.inventory.agents[1].account_slot);
  assert.notEqual(built.inventory.agents[0].account_slot, built.inventory.agents[2].account_slot);
  assert.deepEqual(built.inventory.agents.map((agent) => agent.accepting), [true, false, true]);
  assert.doesNotMatch(JSON.stringify(built), /private-profile|example\.com|\/home\/user/);
  const reversed = S.buildLocalStatusPayload(2, 101, [...facts].reverse());
  const slotOf = (snapshot, label) => snapshot.inventory.agents.find((agent) => agent.agent_label === label).account_slot;
  assert.equal(slotOf(reversed, 'Angela'), slotOf(built, 'Angela'), 'account slots survive roster reorder');
  assert.equal(slotOf(reversed, 'Toby'), slotOf(built, 'Toby'));
});

test('C5: exact allowlists make private ids, paths, emails and absolute resources unrepresentable', () => {
  for (const mutate of [
    (v) => { v.inventory.accounts[0].account_id = 'provider-secret'; },
    (v) => { v.inventory.agents[0].email = 'person@example.com'; },
    (v) => { v.inventory.agents[0].agent_label = '/home/private/agent'; },
    (v) => { v.resources.ram_free_bytes = 123456; },
    (v) => { v.resources.cpu_used_pct = 101; }
  ]) {
    const value = payload(); mutate(value);
    assert.equal(S.validateStatusPayload(value), false);
  }
  assert.deepEqual(Object.keys(payload().resources).sort(), ['cpu_used_pct', 'disk_free_pct', 'ram_free_pct']);
});

test('C5: per-peer permissions independently gate capability and resource disclosure', () => {
  const features = new Set([S.STATUS_FEATURE]);
  assert.equal(S.statusForPeer(payload(), { shareCapabilities: false, shareResources: false }, features), null);
  assert.equal(S.statusForPeer(payload(), { shareCapabilities: true, shareResources: true }, new Set()), null,
    'an old peer without agent-capabilities-v1 receives no accidental disclosure');

  const resourcesOnly = S.statusForPeer(payload(), { shareCapabilities: false, shareResources: true }, features);
  assert.deepEqual(resourcesOnly.inventory, { agents: [], accounts: [] });
  assert.deepEqual(resourcesOnly.projects, []);
  assert.deepEqual(resourcesOnly.resources, { ram_free_pct: 60, disk_free_pct: 70, cpu_used_pct: 20 });

  const capabilitiesOnly = S.statusForPeer(payload(), { shareCapabilities: true, shareResources: false }, features);
  assert.equal(capabilitiesOnly.inventory.agents[0].agent_label, 'Angela');
  assert.equal(capabilitiesOnly.resources, undefined);

  const id = '44444444-4444-4444-8444-444444444444';
  const wire = {
    team_protocol: 1, message_id: id, seq: 1, type: 'status', origin_team: id,
    destination_team: '55555555-5555-4555-8555-555555555555', project: 'msp-company', timestamp: 1,
    correlation_id: '66666666-6666-4666-8666-666666666666', parent_task_id: null,
    features: ['envelope-v1'], provenance: { workflow_id: '77777777-7777-4777-8777-777777777777',
      hop_count: 0, generation: 0, created_at: 1, budget: { tokens: 0, usd: 0, wall_ms: 0, bytes: 1000 }, operator_policy: {} },
    payload: payload()
  };
  assert.equal(E.validateUnsignedEnvelope(wire, new Set(['envelope-v1'])), false,
    'status cannot ride a merely envelope-v1 channel');
  wire.features.push(S.STATUS_FEATURE);
  assert.equal(E.validateUnsignedEnvelope(wire, new Set(['envelope-v1', S.STATUS_FEATURE])), true);
});

test('C5: freshness is local-monotonic; skew and replay cannot refresh; restart is UNKNOWN', (t) => {
  const root = tempRoot(t);
  let now = 10;
  const store = new S.TeamStatusStore(root, () => now);
  assert.equal(store.accept('11111111-1111-4111-8111-111111111111', payload({ measured_at: 9_999_999_999 })), true);
  assert.equal(store.view('11111111-1111-4111-8111-111111111111').freshness, 'fresh', 'future remote clock is only informative');
  now += 89_000;
  assert.equal(store.accept('11111111-1111-4111-8111-111111111111', payload({ measured_at: 1 })), false, 'same-seq replay rejected');
  now += 1_001;
  assert.equal(store.view('11111111-1111-4111-8111-111111111111').freshness, 'stale', 'replay did not refresh receipt age');

  const restarted = new S.TeamStatusStore(root, () => 1);
  assert.equal(restarted.view('11111111-1111-4111-8111-111111111111').freshness, 'unknown');
  assert.equal(restarted.accept('11111111-1111-4111-8111-111111111111', payload()), false, 'persisted sequence still blocks replay after restart');
  assert.equal(restarted.accept('11111111-1111-4111-8111-111111111111', payload({ snapshot_seq: 2, measured_at: 0 })), true);
  assert.equal(restarted.view('11111111-1111-4111-8111-111111111111').freshness, 'fresh');
});

test('C5: unavailable quota is never infinite headroom and advertised head never decides routing', (t) => {
  const root = tempRoot(t);
  const team = '22222222-2222-4222-8222-222222222222';
  const store = new S.TeamStatusStore(root, () => 5);
  assert.equal(store.accept(team, payload()), true);
  assert.equal(store.canAutoRoute(team, 'review'), true);
  assert.equal(store.canAutoRoute(team, 'code'), false, 'unavailable Codex quota is unknown, not unlimited');

  const changedHead = payload({ snapshot_seq: 2, projects: [{ project_id: 'msp-company', advertised_head: 'deadbeef' }] });
  assert.equal(store.accept(team, changedHead), true);
  assert.equal(store.canAutoRoute(team, 'review'), true, 'advertised_head is a hint and does not participate in ancestry/admission');
});

test('C5: a dead quota tick compares producer times and degrades unchanged usage to unavailable', (t) => {
  const root = tempRoot(t);
  const team = '33333333-3333-4333-8333-333333333333';
  const store = new S.TeamStatusStore(root, () => 5);
  assert.equal(store.accept(team, payload({ measured_at: 1_000 })), true);
  assert.equal(store.accept(team, payload({ snapshot_seq: 2, measured_at: 2_001 })), true);
  assert.equal(store.view(team).inventory.accounts[0].quota.kind, 'unavailable');
  assert.equal(store.canAutoRoute(team, 'review'), false, 'incoherent reset is unknown, never free headroom');

  const reordered = S.buildLocalStatusPayload(3, 3_000, [
    { accountKey: 'account-y', agent_label: 'Toby', skills: ['code'], provider: 'codex', plan_tier: 'Plus', accepting: true, quota: { kind: 'measured', five_hour_used_pct: 80, resets_at: 9_000 } },
    { accountKey: 'account-x', agent_label: 'Angela', skills: ['review'], provider: 'claude', plan_tier: 'Max 20x', accepting: true, quota: { kind: 'measured', five_hour_used_pct: 25, weekly_used_pct: 40, resets_at: 2_000 } }
  ]);
  const original = S.buildLocalStatusPayload(1, 1_000, [
    { accountKey: 'account-x', agent_label: 'Angela', skills: ['review'], provider: 'claude', plan_tier: 'Max 20x', accepting: true, quota: { kind: 'measured', five_hour_used_pct: 25, weekly_used_pct: 40, resets_at: 2_000 } },
    { accountKey: 'account-y', agent_label: 'Toby', skills: ['code'], provider: 'codex', plan_tier: 'Plus', accepting: true, quota: { kind: 'measured', five_hour_used_pct: 80, resets_at: 9_000 } }
  ]);
  const reorderRoot = tempRoot(t), reorderedStore = new S.TeamStatusStore(reorderRoot, () => 5);
  assert.equal(reorderedStore.accept(team, original), true);
  assert.equal(reorderedStore.accept(team, reordered), true);
  const angelaSlot = reordered.inventory.agents.find((agent) => agent.agent_label === 'Angela').account_slot;
  assert.equal(reorderedStore.view(team).inventory.accounts.find((account) => account.account_slot === angelaSlot).quota.kind, 'unavailable',
    'dead-tick follows the same account after roster order flips');
});

test('C5: only the TeamLink permission mutation persists trust settings; runtime snapshots stay ignored', (t) => {
  const root = tempRoot(t), userData = tempRoot(t);
  const link = new TeamLink({ hiveRoot: () => root, userDataDir: () => userData, hostName: 'local', mspcVersion: 'test', capabilities: [] });
  link.ensureSelf();
  const storeFile = path.join(root, 'teams.json');
  const trust = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  trust.peers.peer = { ...trust.self, team_id: 'peer', shareCapabilities: undefined, shareResources: undefined };
  fs.writeFileSync(storeFile, JSON.stringify(trust));
  assert.deepEqual(link.peerSharing('peer'), { shareCapabilities: false, shareResources: false }, 'legacy absence is OFF, never inferred from trust or role');
  assert.equal(link.setPeerSharing('peer', { shareCapabilities: true, shareResources: false }), true);
  const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8')).peers.peer;
  assert.equal(saved.shareCapabilities, true);
  assert.equal(saved.shareResources, false);
  assert.deepEqual(link.peerSharing('peer'), { shareCapabilities: true, shareResources: false });

  const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  assert.equal((index.match(/ipcMain\.handle\('teams:setPeerSharing'/g) ?? []).length, 1);
  const mainFiles = [];
  (function walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name); if (entry.isDirectory()) walk(at); else if (entry.name.endsWith('.ts')) mainFiles.push(at);
  }})(path.join(ROOT, 'src/main'));
  const writers = mainFiles.flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/\.share(?:Capabilities|Resources)\s*=\s*/g)].map(() => file));
  assert.deepEqual([...new Set(writers)], [path.join(ROOT, 'src/main/teamlink/teamlink.ts')], 'TeamLink is the unique permission writer');
  new S.TeamStatusStore(root, () => 0);
  assert.equal(fs.readFileSync(path.join(root, 'team', '.gitignore'), 'utf8'), '*\n!.gitignore\n');
  fs.writeFileSync(path.join(root, 'team', 'status-snapshots.json'), '{broken', 'utf8');
  new S.TeamStatusStore(root, () => 0);
  assert.ok(fs.readdirSync(path.join(root, 'team')).some((name) => name.startsWith('status-snapshots.json.corrupt-')),
    'corrupt runtime hints are quarantined for evidence instead of silently overwritten');
});
