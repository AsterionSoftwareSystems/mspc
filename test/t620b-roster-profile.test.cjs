'use strict';

/**
 * t-620 S3+S4 (research/munder-difflin/t620-roster-availability.md §3): the
 * roster must stop calling a seasoned agent "a fresh harness" forever just
 * because no one wrote it a job title, and "no activity yet" must stop
 * meaning the same thing for a genuinely new hire and a restarted veteran.
 *
 * S3 — the placeholder never persists as a role:
 *   - preferredAgentRole's last-resort branch no longer hands back a
 *     transient/placeholder caption just because nothing better was offered;
 *   - HiveManager.migrateTransientRoles() is an idempotent boot pass that
 *     clears any role already sitting in registry.json that matches the same
 *     transient pattern;
 *   - agentProfile.ts's pure formatter builds "no written role — …" from
 *     whatever is actually on disk (memory.md line count, a real cwd, the
 *     newest inbox/.done entry), and writeFleetSnapshot fills it into a new
 *     `profile` field only when `role` is unset;
 *   - rosterContext() prefers role, then profile, then the bare 'agent' floor.
 *
 * S4 — the activity caption:
 *   - lastActiveSecAgo (session-scoped telemetry, always null after a
 *     restart) falls back to the registry's persisted lastSeen ("last seen
 *     Xh ago (before this session)"); only when both are absent does it say
 *     "no activity recorded".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { isDurableRole, preferredAgentRole } = loadTs('src/shared/agentRole.ts');
const { agentProfileCaption, readAgentProfileInput, buildAgentProfile } = loadTs('src/main/agentProfile.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'md-t620b-'));
}

// --- S3: preferredAgentRole never hands back a placeholder -----------------

test('preferredAgentRole drops a transient/placeholder caption instead of persisting it', () => {
  assert.equal(preferredAgentRole('a fresh harness', undefined), '', 'the hire-flow default is never a role');
  assert.equal(preferredAgentRole(undefined, 'a fresh harness'), '', 'nor as a stale fallback');
  assert.equal(preferredAgentRole('idle', 'awaiting'), '', 'a status caption on either side is not a role');
  const hire = 'Repo janitor — keeps the tree clean';
  assert.equal(preferredAgentRole('a fresh harness', hire), hire, 'a real durable fallback still wins');
  assert.equal(isDurableRole('a fresh harness'), false);
});

// --- S3: the boot migration --------------------------------------------------

test('migrateTransientRoles clears a persisted placeholder and is idempotent', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'God', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'w1', name: 'W1', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'w2', name: 'W2', provider: 'claude', cwd: home, role: 'Repo janitor' });
  // Simulate a pre-migration registry.json (an older build's hire flow wrote
  // the literal placeholder straight into the role field).
  const reg = hive.registry();
  reg.agents.w1.role = 'a fresh harness';
  fs.writeFileSync(path.join(home, 'hive', 'registry.json'), JSON.stringify(reg));

  const first = hive.migrateTransientRoles();
  assert.deepEqual(first, ['w1']);
  assert.equal(hive.registry().agents.w1.role, undefined, 'the placeholder is cleared, not replaced');
  assert.equal(hive.registry().agents.w2.role, 'Repo janitor', 'a real role is untouched');
  assert.equal(hive.registry().agents.god.role, 'orchestrator (god)', 'god\'s own label is not transient — untouched');

  const second = hive.migrateTransientRoles();
  assert.deepEqual(second, [], 'nothing left to clear — safe to run every boot');
});

test('main: the boot migration runs right before the disconnect sweep', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(idx, /hive\.migrateTransientRoles\(\);[^\n]*\n\s*disconnectOrphanedAgents\(\);/);
});

// --- S3: the disk-derived profile formatter (pure) --------------------------

test('agentProfileCaption: a seasoned agent reads as seasoned, not fresh', () => {
  const now = Date.now();
  const caption = agentProfileCaption({ memoryLines: 934, cwdExists: true, doneMtimeMs: now - 2 * 3600_000, now });
  assert.match(caption, /^no written role — /);
  assert.match(caption, /934-line memory/);
  assert.match(caption, /has a worktree/);
  assert.match(caption, /last handled message 2h ago/);
});

test('agentProfileCaption: a genuinely fresh agent reads as fresh', () => {
  const caption = agentProfileCaption({ memoryLines: 0, cwdExists: false, doneMtimeMs: null, now: Date.now() });
  assert.match(caption, /no memory yet/);
  assert.doesNotMatch(caption, /has a worktree/);
  assert.match(caption, /no handled messages yet/);
});

test('readAgentProfileInput: built from a real fixture agent dir, never throws on a missing one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t620b-profile-'));
  try {
    fs.writeFileSync(path.join(dir, 'memory.md'), Array.from({ length: 41 }, (_, i) => `line ${i}`).join('\n'));
    const doneDir = path.join(dir, 'inbox', '.done');
    fs.mkdirSync(doneDir, { recursive: true });
    fs.writeFileSync(path.join(doneDir, 'msg-old.json'), '{}');
    const oldMs = Date.now() - 5000;
    fs.utimesSync(path.join(doneDir, 'msg-old.json'), oldMs / 1000, oldMs / 1000);
    fs.writeFileSync(path.join(doneDir, 'msg-new.json'), '{}');

    const input = readAgentProfileInput(dir, dir);
    assert.equal(input.memoryLines, 41);
    assert.equal(input.cwdExists, true);
    assert.ok(input.doneMtimeMs > oldMs + 1000, 'the NEWEST .done entry wins, not the first one found');

    const missing = readAgentProfileInput(path.join(dir, 'nope'), undefined);
    assert.deepEqual({ memoryLines: missing.memoryLines, cwdExists: missing.cwdExists, doneMtimeMs: missing.doneMtimeMs }, { memoryLines: 0, cwdExists: false, doneMtimeMs: null });

    assert.match(buildAgentProfile(dir, dir), /41-line memory/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- S3: writeFleetSnapshot wires role -> profile fallback (source pin) ----

test('main: writeFleetSnapshot fills `profile` only when role is unset, and never the bare "agent"/"a fresh harness" filler', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = idx.indexOf('function writeFleetSnapshot(');
  const fn = idx.slice(at, idx.indexOf('\n}\n', at));
  assert.match(fn, /const role = a\.role \|\| \(a\.isGod \? 'orchestrator' : undefined\);/);
  assert.match(fn, /profile: role \|\| !hiveRoot \? undefined : cachedAgentProfile\(/);
  assert.doesNotMatch(fn, /'a fresh harness'/);
  assert.doesNotMatch(fn, /: 'agent'/);
  assert.match(fn, /lastSeen: a\.lastSeen \?\? null,/);
});

// --- S4: rosterContext's activity + role fallbacks --------------------------

function floorWith(t, rows) {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  fs.writeFileSync(path.join(home, 'hive', 'fleet.json'), JSON.stringify({ ts: Date.now(), agents: rows }));
  return hive;
}

test('rosterContext: no session activity but a persisted lastSeen reads as "before this session", not "no activity"', (t) => {
  const twoHoursAgo = Date.now() - 2 * 3600_000;
  const hive = floorWith(t, [
    { id: 'w1', name: 'W1', role: 'Repo janitor', lastActiveSecAgo: null, lastSeen: twoHoursAgo, inboxBacklog: 0 }
  ]);
  const line = hive.rosterContext();
  assert.match(line, /last seen 2h ago \(before this session\)/);
  assert.doesNotMatch(line, /no activity recorded/);
});

test('rosterContext: neither session activity nor a persisted lastSeen reads as "no activity recorded"', (t) => {
  const hive = floorWith(t, [
    { id: 'w1', name: 'W1', role: 'Repo janitor', lastActiveSecAgo: null, lastSeen: null, inboxBacklog: 0 }
  ]);
  assert.match(hive.rosterContext(), /no activity recorded/);
});

test('rosterContext: session activity always wins over the lastSeen fallback', (t) => {
  const hive = floorWith(t, [
    { id: 'w1', name: 'W1', role: 'Repo janitor', lastActiveSecAgo: 30, lastSeen: Date.now() - 999_000_000, inboxBacklog: 0 }
  ]);
  const line = hive.rosterContext();
  assert.match(line, /active 30s ago/);
  assert.doesNotMatch(line, /before this session/);
});

test('rosterContext: an unset role falls to the disk-derived profile before the bare "agent" filler', (t) => {
  const hive = floorWith(t, [
    { id: 'w1', name: 'W1', profile: 'no written role — 934-line memory, has a worktree, last handled message 2h ago', lastActiveSecAgo: 5, inboxBacklog: 0 },
    { id: 'w2', name: 'W2', lastActiveSecAgo: 5, inboxBacklog: 0 }
  ]);
  const line = hive.rosterContext();
  assert.match(line, /w1 "W1" \(no written role — 934-line memory/, 'profile stands in for the missing role');
  assert.match(line, /w2 "W2" \(agent,/, 'no role and no profile — the last-resort floor');
});
