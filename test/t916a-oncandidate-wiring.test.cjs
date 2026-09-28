'use strict';

/**
 * t-916 TIP 1 — the WIRING, not just the rule.
 *
 * t916a-peer-presence pins what the snapshot does with a live sighting. It says nothing about the
 * code that RECORDS one, and a mutant matrix proved that gap rather than suggesting it: making the
 * handler record a sighting for ANY announce (paired or not), and removing the per-layer reset,
 * both survived all nine cases.
 *
 * That is the third time this exact class has cost me — Jim found it as the producer gap in t-890
 * (G1-G3) and again as the wiring gap in t-898. The shape: a card's value lives in a handler, the
 * tests exercise the pure function the handler calls, and the handler itself is unpinned. So this
 * file slices the real `onCandidate` out of index.ts and runs it.
 *
 * `onCandidate` is a nested arrow inside `startTeamLink`, not a top-level declaration, so it cannot
 * be looked up by name: it is located as the `onCandidate` property of the Discovery options object
 * and its initializer is evaluated with the module scope it expects (createIndexContext, t-778).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const PEER = 'peer-1';
const OTHER = 'stranger-9';

/** The source text of the `onCandidate` arrow passed to Discovery. */
function onCandidateSource() {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'onCandidate'
        && ts.isArrowFunction(node.initializer)
        && node.initializer.parameters.length === 2) {
      found = node.initializer.getText(sf);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  assert.ok(found, 'onCandidate must still be an arrow property on the Discovery options');
  return found;
}

const ARROW = onCandidateSource();

function peerRecord(over = {}) {
  return { team_id: PEER, codename: 'Graceful Chili', host_name: 'winbox', os: 'win',
    fingerprint: 'FP1', role: 'normal', pubkey: 'PK', pairedAt: 1, last_seen: 1,
    addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: 1 }],
    orchestrationConsent: true, ...over };
}

/** Build a context, evaluate the real arrow into it, and hand back the handler plus the spies. */
function handler({ peers = { [PEER]: peerRecord() }, now = 1_700_000_000_000, addressChanged = false } = {}) {
  let broadcasts = 0;
  const logged = [];
  const announced = [];
  let addressCalls = [];
  const seen = new Map();
  const context = createIndexContext({
    teamPeerSeen: seen,
    layerIsCurrent: () => true,
    pinnedIdentityConflict: () => null,
    // t-898 (merged): onCandidate now also decides whether the announce is worth a LOG row, and
    // that calls imports. Per indexTeamModuleVars.cjs, imports are the harness's job — a derived
    // null seed cannot stand in for a function the slice invokes.
    shouldLogAnnounce: require('./load-ts.cjs')('src/main/teamlink/announceLog.ts').shouldLogAnnounce,
    TEAM_ANNOUNCE_LOG_POLICY: require('./load-ts.cjs')('src/main/teamlink/announceLog.ts').TEAM_ANNOUNCE_LOG_POLICY,
    teamAnnounceLog: new Map(),
    // t-916 TIP 3 (Kelly's P4): the same seam, now COUNTED — the re-announce on an address change
    // was real and unpinned. Additive with the t-898 block above; only this one line is replaced.
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => logged.push(row) },
    pairing: { onAnnounce: (a, addr) => announced.push({ team_id: a.team_id, addr }) },
    link: {
      listPeers: () => peers,
      markPeerAddress: (id, addr) => { addressCalls.push({ id, ...addr }); return addressChanged; }
    },
    Date: { now: () => now }
  });
  vm.runInContext(`globalThis.__onCandidate = ${ts.transpileModule(ARROW, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText.replace(/;\s*$/, '')};`, context);
  const fn = vm.runInContext('globalThis.__onCandidate', context);
  return { fn, logged, announced, seen, addressCalls, context, broadcasts: () => broadcasts };
}

const announce = (team_id) => ({ v: 1, app: 'mspc-teams', team_id, codename: 'C', os: 'win',
  fingerprint: 'FP1', port: 53318, team_protocol: 1 });

test('t916a-w (1) an announce from a PAIRED peer records a live sighting', () => {
  const h = handler();
  h.fn(announce(PEER), '192.168.10.196');
  assert.equal(h.seen.get(PEER), 1_700_000_000_000, 'the sighting is stamped with now()');
});

test('t916a-w (2) an announce from a STRANGER records no sighting — presence is for paired peers', () => {
  // The mutant that dropped the `listPeers()` check survived nine cases. This is the case that
  // kills it: an unpaired candidate must not enter the presence map at all.
  const h = handler();
  h.fn(announce(OTHER), '192.168.10.50');
  assert.equal(h.seen.size, 0, 'a stranger is a candidate, not a presence');
  assert.equal(h.seen.has(OTHER), false);
});

test('t916a-w (3) the stranger is still processed as a candidate and still logged', () => {
  const h = handler();
  h.fn(announce(OTHER), '192.168.10.50');
  assert.deepEqual(h.announced, [{ team_id: OTHER, addr: '192.168.10.50' }],
    'skipping presence must not skip discovery');
  assert.equal(h.logged.length, 1);
});

test('t916a-w (4) repeated announces keep moving the sighting forward', () => {
  const first = handler({ now: 1_000 });
  first.fn(announce(PEER), '192.168.10.196');
  assert.equal(first.seen.get(PEER), 1_000);
  const later = handler({ now: 99_000 });
  later.fn(announce(PEER), '192.168.10.196');
  assert.equal(later.seen.get(PEER), 99_000);
});

test('t916a-w (5) the durable address is consulted with the address the announce came FROM', () => {
  const h = handler();
  h.fn(announce(PEER), '192.168.10.77');
  assert.deepEqual(h.addressCalls, [{ id: PEER, host: '192.168.10.77', port: 53318 }]);
});

test('t916a-w (6) a stranger never reaches the trust store', () => {
  const h = handler();
  h.fn(announce(OTHER), '192.168.10.50');
  assert.deepEqual(h.addressCalls, [], 'an unpaired announce must never write teams.json');
});

test('t916a-w (7) the presence map is per-layer: stopTeamLink resets it', () => {
  // The other mutant that survived: dropping the reset. Read from the source, because the reset is
  // a statement in stopTeamLink rather than something this handler can be asked about.
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const stop = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'stopTeamLink');
  assert.ok(stop, 'stopTeamLink must still be a top-level function');
  assert.match(stop.getText(sf), /teamPeerSeen\s*=\s*new Map\(\)/,
    'a layer that stopped must not leave a stale presence behind for the next one');
});


/**
 * t-916 TIP 3 (Kelly's P4 nit from the TIP 1 gate) — the broadcast on an address change was in the
 * code and NOT pinned: removing it survived her whole set. A peer that moved is only visible if a
 * snapshot is pushed, so the missing test made a real symptom invisible to the suite.
 *
 * Written as a COMPARISON, because my first attempt asserted that an unchanged address broadcasts
 * nothing — which is false: this handler already pushes one snapshot per accepted announce, and
 * that is pre-existing behaviour, not mine. Counting the DIFFERENCE isolates the conditional
 * broadcast that P4 is actually about.
 */
test('t916a-w (8) P4: a CHANGED address pushes an EXTRA snapshot beyond the per-announce one', () => {
  const unchanged = handler({ addressChanged: false });
  unchanged.fn(announce(PEER), '192.168.10.196');

  const changed = handler({ addressChanged: true });
  changed.fn(announce(PEER), '192.168.10.77');

  assert.ok(changed.broadcasts() > unchanged.broadcasts(),
    `a peer that moved must reach the UI: ${changed.broadcasts()} vs ${unchanged.broadcasts()}`);
});
