// t-629c Phase 1: config defaults (every teams.* capability OFF, §0.1) and a source-pin proving
// index.ts's startTeamLink() checks `teams.enabled` BEFORE any key generation, socket, or
// server call — the "layer OFF ⇒ zero listeners, zero files written" contract (D13 tier 1,
// §0.11). index.ts itself can't run under node:test (it's a full Electron entry point with
// app-level side effects at module load), so this is a source-text assertion, the same pattern
// t-620b used for disconnectOrphanedAgents/migrateTransientRoles ordering.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('DEFAULT_TEAMS_CONFIG: every capability starts OFF (§0.1)', () => {
  const loadTs = require('./load-ts.cjs');
  const C = loadTs('src/main/config.ts');
  const d = C.DEFAULT_TEAMS_CONFIG;
  for (const key of [
    'enabled', 'discovery', 'peerComm', 'remoteTaskOut', 'remoteTaskIn', 'autoReturn',
    'artifactTransfer', 'codeTransfer', 'crossTeamAudit', 'sharedCodeValidation', 'orchestrator',
    'selfDevelopment', 'autoUpdateCycles', 'emergencyStop'
  ]) {
    assert.equal(d[key], false, `teams.${key} must default to false`);
  }
});

test('readConfig deep-fills a partially-persisted teams object (a patch that only touched `enabled`)', () => {
  const os = require('node:os');
  const loadTs = require('./load-ts.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t629c-cfg-'));
  const before = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ teams: { enabled: true } }), 'utf8');
    const C = loadTs('src/main/config.ts');
    const cfg = C.readConfig();
    assert.equal(cfg.teams.enabled, true);
    assert.equal(cfg.teams.discovery, false, 'an absent sibling toggle must read as false, not undefined');
    assert.equal(cfg.teams.peerComm, false);
  } finally {
    if (before === undefined) delete process.env.CTH_TEST_CONFIG_DIR; else process.env.CTH_TEST_CONFIG_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeConfig: a patch touching only ONE teams toggle never drops its siblings from the persisted file', () => {
  const os = require('node:os');
  const loadTs = require('./load-ts.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t629c-cfg2-'));
  const before = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    const C = loadTs('src/main/config.ts');
    C.writeConfig({ teams: { ...C.DEFAULT_TEAMS_CONFIG, enabled: true, discovery: true } });
    C.writeConfig({ teams: { enabled: false } }); // a patch that only names ONE toggle
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(onDisk.teams.enabled, false);
    assert.equal(onDisk.teams.discovery, true, 'discovery must survive an unrelated patch to enabled');
  } finally {
    if (before === undefined) delete process.env.CTH_TEST_CONFIG_DIR; else process.env.CTH_TEST_CONFIG_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('index.ts: startTeamLink checks teams.enabled before ensureSelf/Discovery/startPairingServer', () => {
  const src = read('src/main/index.ts');
  const fnStart = src.indexOf('function startTeamLink(');
  assert.ok(fnStart !== -1, 'startTeamLink must exist in index.ts');
  const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
  const body = src.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);

  const guardIdx = body.indexOf('if (!teams?.enabled) {');
  assert.ok(guardIdx !== -1, 'the enabled guard must be an explicit block');
  const guardEndIdx = body.indexOf('\n  }', guardIdx);
  const returnIdx = body.indexOf('return;', guardIdx);
  assert.ok(guardEndIdx !== -1, 'the enabled guard block must close');
  assert.ok(returnIdx > guardIdx && returnIdx < guardEndIdx,
    'disabled Teams must return from inside its guard block before any layer side effect');

  for (const call of ['ensureSelf(', 'new Discovery(', 'startPairingServer(']) {
    const callIdx = body.indexOf(call);
    assert.ok(callIdx !== -1, `${call} must be called somewhere in startTeamLink`);
    assert.ok(guardEndIdx < callIdx, `${call} must come AFTER the complete enabled guard block, not inside/before it`);
  }
});

test('index.ts: startTeamLink is wired to onConfigWritten (live toggle, no restart required) and called once at boot', () => {
  const src = read('src/main/index.ts');
  // t-940 RE-ANCHORED, invariant unchanged: the layer still follows config writes, and is still
  // started exactly once at boot. What t-940 added is a CONDITION on the rebuild, and it is
  // deliberate — completing a pairing writes its grants from inside the gateway's own confirm
  // handler, and an unconditional rebuild there destroyed the socket that still had the reply to
  // write (1 paired / 0 paired on the wire). `teamLayerNeedsRebuild` compares the four keys a
  // transport is actually built from; everything else Teams owns is read live where it decides.
  // The behaviour of that decision is measured in t940 W5f/W5g, not here.
  assert.match(src, /onConfigWritten\(\(next\) => \{ if \(teamLayerNeedsRebuild\(next\.teams\)\) startTeamLink\(next\.teams\); \}\);/);
  assert.match(src, /startTeamLink\(readConfig\(\)\.teams\);/);
});

test('index.ts: stopTeamLink tears down discovery and the pairing server (idempotent restart-from-scratch on every config save)', () => {
  const src = read('src/main/index.ts');
  const fnStart = src.indexOf('function stopTeamLink(');
  const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
  const body = src.slice(fnStart, fnEnd);
  // t-772 R1/H1: teardown became DETACH-then-CLOSE, so the closers no longer read the module
  // variables (already null by then) — each holds the handle it detached. Re-anchored to that
  // shape, NOT loosened: this still demands a discovery stop() and a pairing-server close() inside
  // stopTeamLink, and now additionally demands the detach each one depends on, which is the whole
  // point of the rewrite (a closer that read the nulled module variable would close nothing).
  assert.match(body, /const discovery = teamDiscovery; teamDiscovery = null;/);
  assert.match(body, /const pairingServer = teamPairingServer; teamPairingServer = null;/);
  assert.match(body, /\{ name: 'discovery', run: \(\) => discovery\?\.stop\(\) \}/);
  assert.match(body, /\{ name: 'pairing server', run: \(\) => pairingServer\?\.close\(\) \}/);
});
