'use strict';

/**
 * t-940 — THE THREE THINGS THE OPERATOR COULD NOT DO, each measured where it broke.
 *
 * The report, on two real machines running 0.4.663/664: "presiono emparejar, la app dice que acepte
 * del otro lado, presiono emparejar, y es solo emparejar - emparejar - emparejar emparejar, nada de
 * 'tal equipo envio una solicitud, aceptar?'" … "no hay boton de busqueda de equipos, osea que es
 * random todo" … "me dijo que envio el mensaje pero reboto porque tengo que aceptar un boton de
 * salida o enrutamiento PERO EN NINGUN LUGAR DE LA APP EXISTE ESE PUTO PERMISO".
 *
 * Three defects, three groups below.
 *
 * WHAT IS REAL HERE: the whole of `pairing.ts` (`PairingState`, `completeSymmetricPairing`,
 * `recordCandidateHandshake`, `resolvePairingSelection`, `ownDisclosureIfLocallyConfirmed`), the
 * real `Discovery` class, and `teamsSnapshot` / `teamsScanNow` / `runTeamSweep` / `findPeerByLabel`
 * sliced out of `src/main/index.ts` by name through the TS AST.
 *
 * WHAT IS FAKED: the two pairing wire calls (`requestHandshake`, `requestPairingConfirm`) and the
 * TCP connect. `twoMachines()` below wires them to the OTHER machine's server handlers in the exact
 * order `startPairingServer` uses — `ownConfirmIfReady` is snapshotted BEFORE `onConfirm` can
 * finalize and erase the pending row (`startPairingServer`'s confirm branch, where `ownConfirmIfReady`
 * is read before `onConfirm`), and getting that order wrong in the
 * fixture would hide the very bug it exists to catch, so W4 pins the order itself.
 *
 * WHAT NO TEST HERE CAN SEE, said plainly: whether a datagram or a TCP segment actually crosses a
 * real LAN. Two Windows machines that cannot hear each other's multicast will still fail to find
 * each other, and nothing in this file would go red. What it does measure is that once the bytes
 * DO arrive, the ceremony closes, the screen says what happened, and no invisible permission stops
 * a message afterwards.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const SOURCE_FILE = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);

function sliceFunctions(names) {
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) found.set(node.name.text, node.getText(SOURCE_FILE));
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(SOURCE_FILE, visit);
  for (const name of names) assert.ok(found.has(name), `${name} must still be a top-level function in index.ts`);
  return names.map((n) => found.get(n)).join('\n\n');
}

const transpile = (source) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

const pairing = loadTs('src/main/teamlink/pairing.ts');
const scanPlan = loadTs('src/main/teamlink/scanPlan.ts');
const probe = loadTs('src/main/teamlink/probe.ts');
const sweepBeat = loadTs('src/main/teamlink/sweepBeat.ts');
const heartbeat = loadTs('src/main/teamlink/heartbeat.ts');
const discoveryModule = loadTs('src/main/teamlink/discovery.ts');

// ---------------------------------------------------------------------------------------------
// GROUP 1 — PAIRING CLOSES.
// ---------------------------------------------------------------------------------------------

const FP = { A: 'AAFP', B: 'BBFP' };

const handshakeOf = (id) => ({ team_id: id, pubkey: `${id}-PK`, fingerprint: FP[id],
  codename: id === 'A' ? 'Graceful Chili' : 'Kind Chili', os: id === 'A' ? 'win' : 'linux',
  port: 53318, sig: 'SIG' });

const confirmOf = (id) => ({ kind: 'confirm', team_id: id, team_name: `${id} team`,
  codename: id === 'A' ? 'Graceful Chili' : 'Kind Chili', os: id === 'A' ? 'win' : 'linux',
  host_name: id === 'A' ? 'winbox' : 'mint', mspc_version: '0.4.665', team_protocol: 1,
  capabilities: [], role: 'normal', pubkey: `${id}-PK`, fingerprint: FP[id], port: 53318, sig: 'SIG' });

/**
 * Two machines, each with a REAL `PairingState`, wired to each other through the same two calls
 * production makes. `press(id)` is that machine's operator pressing the one pairing button, and it
 * runs the real `pairTeam` decision order: resolve what was pressed, handshake if it is a bare
 * candidate, then `completeSymmetricPairing`.
 */
function twoMachines() {
  const machines = {
    A: { id: 'A', state: new pairing.PairingState(), paired: new Set(), pinned: new Map(), confirmOrder: [] },
    B: { id: 'B', state: new pairing.PairingState(), paired: new Set(), pinned: new Map(), confirmOrder: [] }
  };
  const other = (id) => machines[id === 'A' ? 'B' : 'A'];

  const finalize = (machine, teamId) => {
    if (!machine.state.readyToTrust(teamId)) return;
    const record = machine.state.finalizeTrust(teamId, 'discovery', () => true);
    if (record) { machine.paired.add(record.team_id); machine.pinned.set(record.team_id, record.fingerprint); }
  };

  /** The server half of the far machine, in `startPairingServer`'s order. */
  /** Directions that do not work: `blocked.has('A->B')` means A cannot open a socket to B. */
  const blocked = new Set();
  const wire = {
    requestHandshake: (to, from) => {
      if (blocked.has(`${from}->${to}`)) { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; }
      const server = machines[to];
      server.state.recordHandshake(handshakeOf(other(to).id), '10.0.0.1', 53318);
      return handshakeOf(to);
    },
    requestPairingConfirm: (to, record, from) => {
      if (blocked.has(`${from}->${to}`)) { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; }
      const server = machines[to];
      // gateway.ts's confirm branch — snapshot our own disclosure BEFORE onConfirm can finalize and erase the
      // pending row. W4 is the negative control for this line.
      const row = server.state.getPending(record.team_id);
      const out = pairing.ownDisclosureForInbound({ pending: row, verifiedFingerprint: record.fingerprint,
        pinnedFingerprint: server.pinned.get(record.team_id), build: () => confirmOf(to) });
      server.confirmOrder.push(out ? `own-then-theirs:${out.reason}` : 'theirs-only');
      server.state.recordPeerConfirm(record);
      finalize(server, record.team_id);
      return out?.record ?? { kind: 'pending' };
    }
  };

  const press = async (id, expectedFingerprint) => {
    const me = machines[id];
    const peerId = other(id).id;
    const fingerprint = expectedFingerprint ?? FP[peerId];
    const selection = pairing.resolvePairingSelection(me.state, peerId, fingerprint);
    assert.ok(selection, `machine ${id} pressed a row that no longer resolves`);
    // index.ts's `pairTeam` order: the press is recorded BEFORE anything is dialled.
    me.state.requestPairing(peerId, fingerprint);
    try {
      if (selection.kind === 'candidate') {
        const reply = wire.requestHandshake(peerId, id);
        assert.ok(pairing.recordCandidateHandshake(me.state, selection.candidate, reply),
          'the handshake reply must bind to the candidate that was pressed');
      }
      await pairing.completeSymmetricPairing(me.state, peerId,
        async () => wire.requestPairingConfirm(peerId, confirmOf(id), id),
        (teamId) => finalize(me, teamId));
    } catch (error) {
      return { ok: false, error: String(error && error.message) };
    }
    return { ok: true };
  };

  /** Multicast: each machine hears the other and lists it as a candidate. */
  const announce = () => {
    for (const id of ['A', 'B']) {
      const peer = other(id);
      machines[id].state.onAnnounce({ team_id: peer.id, codename: confirmOf(peer.id).codename,
        os: confirmOf(peer.id).os, fingerprint: FP[peer.id], port: 53318, team_protocol: 1 }, '10.0.0.1');
    }
  };

  /**
   * t-940 R1: one beat's worth of `retryConfirmedPairings` on one machine — our own confirm, sent
   * again through the direction that works, for a row this operator already confirmed and whose
   * peer record never arrived. Mirrors the production loop's conditions exactly.
   */
  const beat = async (id) => {
    const me = machines[id];
    let changed = false;
    for (const row of me.state.listPending()) {
      if (!row.confirmedByMe || row.peerRecord) continue;
      let reply;
      try { reply = wire.requestPairingConfirm(other(id).id, confirmOf(id), id); }
      catch { continue; }
      if (reply.kind !== 'confirm' || !me.state.recordPeerConfirm(reply)) continue;
      finalize(me, row.team_id);
      changed = true;
    }
    return changed;
  };

  return { machines, press, announce, wire, blocked, beat };
}

const pendingView = (machine, teamId) => {
  const row = machine.state.getPending(teamId);
  return row && { confirmedByMe: row.confirmedByMe, hasPeerRecord: !!row.peerRecord };
};

test('W1 — A presses Pair and B is left holding an incoming REQUEST, not a blank candidate', async () => {
  const { machines, press, announce } = twoMachines();
  announce();
  await press('A');
  // A has done everything it can and is waiting.
  assert.deepEqual(pendingView(machines.A, 'B'), { confirmedByMe: true, hasPeerRecord: false });
  assert.equal(machines.A.paired.has('B'), false);
  // B holds a row that carries A's signed disclosure: the ONLY thing missing is B's operator.
  // This is the state the screen used to render as an unlabelled row with a "Pair" button — the
  // same word, in the same shape, as the Discovered row right underneath it.
  assert.deepEqual(pendingView(machines.B, 'A'), { confirmedByMe: false, hasPeerRecord: true });
  assert.equal(machines.B.paired.has('A'), false);
});

test('W2 — B accepts that request and BOTH machines end up paired', async () => {
  const { machines, press, announce } = twoMachines();
  announce();
  await press('A');
  await press('B');
  assert.equal(machines.B.paired.has('A'), true, 'B must be paired after accepting');
  assert.equal(machines.A.paired.has('B'), true, 'A must be paired by B\'s confirm coming back');
  assert.equal(machines.A.state.getPending('B'), undefined, 'a completed ceremony leaves no pending row');
  assert.equal(machines.B.state.getPending('A'), undefined);
});

test('W3 — Pair on one side, Pair on the other: the LocalSend gesture, no second ritual', async () => {
  const { machines, press, announce } = twoMachines();
  announce();
  // Both operators press the SAME button, on the row each of them is looking at. B is pressing
  // what it believes is a Discovered row; `resolvePairingSelection` routes it to the pending one,
  // which is why one press is enough and not a fresh handshake that starts over.
  await press('A');
  await press('B');
  assert.equal(machines.A.paired.has('B') && machines.B.paired.has('A'), true);
});

test('W4 — the fixture\'s own order is the production order (negative control for ownConfirmIfReady)', async () => {
  const { machines, press, announce } = twoMachines();
  announce();
  await press('A');
  await press('B');
  // A's server saw B's confirm arrive when A had already confirmed locally: it MUST have handed
  // back its own disclosure in the same exchange. If the fixture called onConfirm first, the
  // pending row would be gone, the reply would be 'pending', and W2 would pass for the wrong
  // reason — B finalizing alone while A never learned anything.
  assert.deepEqual(machines.A.confirmOrder, ['own-then-theirs:confirmed']);
  // B's server, in contrast, was asked first while its operator had NOT confirmed: nothing to
  // disclose, and that is what keeps "handshake" from meaning "trust".
  assert.deepEqual(machines.B.confirmOrder, ['theirs-only']);
});

test('W5 — an accept for a fingerprint that is no longer the one on screen is refused', async () => {
  const { machines, press, announce } = twoMachines();
  announce();
  await press('A');
  await assert.rejects(() => press('B', 'NOT-THE-KEY-SHOWN'),
    /pressed a row that no longer resolves|no pending pairing/);
  assert.equal(machines.B.paired.has('A'), false);
});

test('W5b — ONE TCP DIRECTION IS ENOUGH: A refused, B works, one click each, both paired', async () => {
  // Ryan's measurement on two real TeamLink worlds, and the reason the operator could press Pair
  // on both machines all evening without pairing either: A's click hit ECONNREFUSED and took A's
  // consent with it, so B's successful click asked A for a disclosure A would no longer release.
  const { machines, press, announce, blocked } = twoMachines();
  announce();
  blocked.add('A->B');
  const first = await press('A');
  assert.equal(first.ok, false, 'A cannot reach B at all');
  assert.match(first.error, /ECONNREFUSED/);
  assert.equal(machines.A.paired.size + machines.B.paired.size, 0);
  // B presses the button in front of it. Nothing else happens — no retry, no second press on A.
  const second = await press('B');
  assert.equal(second.ok, true);
  assert.equal(machines.B.paired.has('A'), true, 'B is paired');
  assert.equal(machines.A.paired.has('B'), true, 'and so is A, from the press that was refused');
});

test('W5c — the press is bound to the KEY that was on screen, not to the team_id', async () => {
  // The binding is the safety: a machine that answers to the same team_id on a different key is a
  // different machine, and it must not inherit a click made about the first one.
  const { machines, press, announce, blocked } = twoMachines();
  announce();
  blocked.add('A->B');
  await press('A');
  assert.equal(machines.A.state.hasRequest('B', FP.B), true);
  // B re-keys and handshakes in. The row it makes on A is NOT pre-confirmed.
  machines.A.state.recordHandshake({ ...handshakeOf('B'), fingerprint: 'REKEYED' }, '10.0.0.1', 53318);
  assert.equal(machines.A.state.getPending('B').confirmedByMe, false,
    'a different key does not inherit the operator\'s click');
  // The original key still does.
  machines.A.state.recordHandshake(handshakeOf('B'), '10.0.0.1', 53318);
  assert.equal(machines.A.state.getPending('B').confirmedByMe, true);
});

test('W5d — every ending withdraws the press, so nothing confirms itself later', async () => {
  for (const [name, end] of [
    ['Cancel', (m) => m.state.cancelPending('B')],
    ['Ignore', (m) => m.state.ignore('B')],
    // The real one-way completion: B's handshake arrives (applying the press), B's confirm
    // follows, and the pairing is pinned. The press has been honoured and must not survive it.
    ['a completed pairing', (m) => {
      m.state.recordHandshake(handshakeOf('B'), '10.0.0.1', 53318);
      assert.equal(m.state.recordPeerConfirm(confirmOf('B')), true);
      assert.ok(m.state.finalizeTrust('B', 'discovery', () => true), 'the one-way pairing completes');
    }]
  ]) {
    const { machines, press, announce, blocked } = twoMachines();
    announce();
    blocked.add('A->B');
    await press('A');
    end(machines.A);
    assert.equal(machines.A.state.hasRequest('B', FP.B), false, `${name} must withdraw the press`);
    machines.A.state.recordHandshake(handshakeOf('B'), '10.0.0.1', 53318);
    assert.equal(machines.A.state.getPending('B').confirmedByMe, false,
      `after ${name}, an inbound handshake must wait for a new click`);
  }
});

test('W5e — a machine we already trust that asks again gets our record back (re-pair)', () => {
  // A machine that lost its half of a pair keeps asking and never gets a confirm, because nothing
  // is pending on the side that never stopped trusting the key.
  //
  // PROVENANCE (Ryan corrected my first version of this line): SYNTHETIC. The operator's log shows
  // inbound pairing requests going unanswered, which is real; it does not show that machine still
  // holding a pin for the asker — its store had no peers and it was running 0.4.658. The case below
  // is the one Ryan reproduced in his two-world harness.
  const disclosed = pairing.ownDisclosureForInbound({ pending: undefined, verifiedFingerprint: FP.A,
    pinnedFingerprint: FP.A, build: () => confirmOf('A') });
  assert.equal(disclosed?.reason, 'already-paired');
  assert.equal(disclosed?.record.team_id, 'A');
  // A DIFFERENT key on that same team_id gets nothing: that is a new machine, not a re-pair.
  assert.equal(pairing.ownDisclosureForInbound({ pending: undefined, verifiedFingerprint: 'REKEYED',
    pinnedFingerprint: FP.A, build: () => confirmOf('A') }), null);
  // And an unpinned peer still needs the ordinary ceremony.
  assert.equal(pairing.ownDisclosureForInbound({ pending: undefined, verifiedFingerprint: FP.A,
    pinnedFingerprint: undefined, build: () => confirmOf('A') }), null);
  // The D5 rule is untouched: a confirmed pending row discloses for the ordinary reason.
  assert.equal(pairing.ownDisclosureForInbound({ pending: { confirmedByMe: true, fingerprint: FP.A },
    verifiedFingerprint: FP.A, pinnedFingerprint: undefined, build: () => confirmOf('A') })?.reason, 'confirmed');
  // …and an UNconfirmed one still discloses nothing.
  assert.equal(pairing.ownDisclosureForInbound({ pending: { confirmedByMe: false, fingerprint: FP.A },
    verifiedFingerprint: FP.A, pinnedFingerprint: undefined, build: () => confirmOf('A') }), null);
});

test('W5f — a pairing grant does not change the transport, so it cannot close a live socket', () => {
  const { teamTransportShape } = loadTs('src/main/teamlink/layer.ts');
  const base = { enabled: true, port: 53318, discovery: true, staticPeers: [{ host: '10.0.0.9', port: 53318 }] };
  const shape = teamTransportShape(base);
  // What `grantOnPair` writes, and what the operator can flip while a pairing is in flight.
  for (const grant of [{ peerComm: true }, { remoteTaskOut: true }, { remoteTaskIn: true },
    { pairGrantMigrated: true }, { emergencyStop: true }, { autoRoute: true }]) {
    assert.equal(teamTransportShape({ ...base, ...grant }), shape,
      `${Object.keys(grant)[0]} moves no socket and must not rebuild the layer`);
  }
  // What genuinely does need a new transport.
  assert.notEqual(teamTransportShape({ ...base, port: 53319 }), shape);
  assert.notEqual(teamTransportShape({ ...base, discovery: false }), shape);
  assert.notEqual(teamTransportShape({ ...base, staticPeers: [] }), shape);
  assert.equal(teamTransportShape({ ...base, enabled: false }), 'off');
  // The same peers in another order are the same transport.
  assert.equal(teamTransportShape({ ...base, staticPeers: [{ host: '10.0.0.9', port: 53318 }] }), shape);
});

/**
 * W5g — the rebuild decision, RUN rather than read.
 *
 * The first version of this was a source pin over the listener, and the mutant matrix showed what
 * that is worth: replacing the guard with `if (false)` left every identifier it looked for still
 * in the text, so the pin passed over a listener that rebuilt the layer on every write — the exact
 * bug. Text pins measure characters. The decision now lives in a function, and this drives it.
 */
test('W5g — the rebuild decision: only a changed transport shape rebuilds, and it latches', () => {
  const REBUILD_SOURCE = sliceFunctions(['teamLayerNeedsRebuild']);
  const layer = loadTs('src/main/teamlink/layer.ts');
  const context = createIndexContext({ teamTransportShape: layer.teamTransportShape });
  vm.runInContext(`${transpile(REBUILD_SOURCE)}\nglobalThis.__needs = teamLayerNeedsRebuild;`, context);
  const needs = (teams) => vm.runInContext('__needs', context)(teams);
  const base = { enabled: true, port: 53318, discovery: true, staticPeers: [] };

  // The layer starts at 'off' (the handle's declared value), so the first real config is a build.
  assert.equal(needs(base), true);
  assert.equal(needs(base), false, 'and the same config again changes nothing');

  // WHAT A COMPLETED PAIRING WRITES. None of it may rebuild the layer: `finalizeAndPinIfReady`
  // writes these from inside the gateway's confirm handler, and a rebuild there destroys the
  // socket that still has the reply to write. That is the 1-paired/0-paired Ryan measured.
  for (const grant of [{ peerComm: true }, { remoteTaskOut: true }, { remoteTaskIn: true },
    { pairGrantMigrated: true }, { emergencyStop: true }, { autoRoute: true }]) {
    assert.equal(needs({ ...base, ...grant }), false,
      `${Object.keys(grant)[0]} moves no socket and must not rebuild the layer`);
  }

  // What genuinely does, each of them once — and the handle latches, so a repeat is quiet.
  for (const change of [{ port: 53319 }, { discovery: false },
    { staticPeers: [{ host: '10.0.0.9', port: 53318 }] }, { enabled: false }]) {
    const next = { ...base, ...change };
    assert.equal(needs(next), true, `${Object.keys(change)[0]} needs a new transport`);
    assert.equal(needs(next), false, `${Object.keys(change)[0]} does not need a second one`);
  }
});

test('W5g2 — and the listener only calls startTeamLink when that decision says so', () => {
  // The wiring half, which no behavioural test can reach: the listener is a top-level call, not a
  // function. Stated as the source pin it is. What it cannot catch is a guard mutated to a
  // constant — W5g above is what catches that, by running the decision.
  const listener = findNode((n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression)
    && n.expression.text === 'onConfigWritten'
    && /startTeamLink/.test(n.getText(SOURCE_FILE)) ? n : null);
  assert.ok(listener, 'the teams config listener must still exist');
  // Whitespace-insensitive: the transpiler reflows the arrow body onto two lines.
  assert.match(codeOf(listener).replace(/\s+/g, ' '),
    /if \(teamLayerNeedsRebuild\(next\.teams\)\) startTeamLink\(next\.teams\)/,
    'the rebuild is conditional on the decision, not unconditional as it was');
});

test('W5h — R1: the WORKING side clicks first and the pair still closes (order must not matter)', async () => {
  // Ryan's R1 H1 at 787b06e08. W5b has the blocked side clicking first, which the stored press
  // already covered; this is the other order, and it failed: A pressed, B accepted, B's outbound
  // confirm hit ECONNREFUSED, and both machines stayed at zero however often either pressed.
  const { machines, press, announce, blocked, beat } = twoMachines();
  announce();
  blocked.add('B->A');                      // B can never open a socket to A
  const first = await press('A');           // the direction that works clicks FIRST
  assert.equal(first.ok, true);
  assert.deepEqual(pendingView(machines.B, 'A'), { confirmedByMe: false, hasPeerRecord: true });
  // B accepts. Its confirm cannot leave — and B is paired anyway, because it already holds A's
  // signed disclosure and its own operator's yes. Only the delivery of B's copy failed.
  const second = await press('B');
  assert.equal(second.ok, true);
  assert.equal(machines.B.paired.has('A'), true, 'B holds both artifacts: it is paired');
  assert.equal(machines.A.paired.has('B'), false, 'A has not heard yet — its record never arrived');
  // A dials on its beat, through the direction that works, and the pair closes.
  assert.equal(await beat('A'), true);
  assert.equal(machines.A.paired.has('B'), true);
  assert.equal(machines.A.state.getPending('B'), undefined, 'and the ceremony is over on both sides');
});

test('W5i — the beat only finishes what this operator confirmed, and only what is still missing', async () => {
  const { machines, press, announce, blocked, beat } = twoMachines();
  announce();
  blocked.add('B->A');
  // Nothing confirmed yet: the beat must not dial, and must not pair anything.
  assert.equal(await beat('A'), false);
  assert.equal(machines.A.paired.size + machines.B.paired.size, 0);
  await press('A');
  await press('B');
  // A is now missing only B's record. One beat completes it; the next has nothing left to do.
  assert.equal(await beat('A'), true);
  assert.equal(await beat('A'), false, 'a completed pairing leaves the beat nothing to retry');
  // And B, which can never reach A, never dials on its own beat either.
  assert.equal(await beat('B'), false);
});

test('W5j — a press that cannot even hand shake is a failed pairing, and the press stays on file', async () => {
  // t-944: this case is named for what it MEASURES. `press()` has two failure points, and with
  // A->B refused from a bare candidate the first one is reached: it dies in `requestHandshake`,
  // before `completeSymmetricPairing` is ever called. Measured with a sentinel thrown from the
  // catch body: of the 60 cases in this file exactly three reach that catch — W5h, W42, W43 — and
  // this is not one of them. It used to say "a failed exchange", which is the OTHER leg; W42 is
  // the case that covers it. Both legs must leave the operator's press on file.
  const { machines, press, announce, blocked } = twoMachines();
  announce();
  blocked.add('A->B');
  const out = await press('A');
  assert.equal(out.ok, false);
  assert.match(out.error, /ECONNREFUSED/);
  assert.equal(machines.A.paired.size, 0);
  assert.equal(machines.A.state.hasRequest('B', FP.B), true, 'and the press is still on file');
});

/**
 * W42/W43 — t-944, from Kelly's advisory on the t-940 re-gate.
 *
 * The catch path t-940 R1 added finalises a pairing whose exchange threw, WHEN both confirms are
 * already on file. The "and not otherwise" half was held up by a source pin in t763 alone: Kelly
 * ran the control (finalise without `readyToTrust`) and every behavioural case in this file stayed
 * green. Two reasons, both worth naming:
 *
 *   1. `twoMachines`' own `finalize` re-checks `readyToTrust` before it pins — exactly as
 *      index.ts's `finalizeAndPinIfReady` does. A guard the fixture repeats is a guard the fixture
 *      measures INSTEAD of the code.
 *   2. `PairingState.finalizeTrust` opens by refusing a third time, on its own.
 *
 * MEASURED BLIND SPOT: because of those two, no pin can change when this decision breaks — the
 * state layer will not let it, so there is no "wrongly trusted peer" to assert. What these two
 * cases pin is the DECISION itself: whether `completeSymmetricPairing` hands the pairing to its
 * `finalize` callback at all, and whether the operator gets the error. Production passes
 * `finalizeAndPinIfReady` as that callback; the day its own guard moves, or another caller passes
 * a callback without one, this is what fails instead of a line of text in t763.
 *
 * The callback here deliberately does NOT repeat the guard, which is the whole point.
 */
function catchPathRun({ peerOnFile }) {
  const state = new pairing.PairingState();
  state.recordHandshake(handshakeOf('B'), '10.0.0.2', 53318);
  if (peerOnFile) state.recordPeerConfirm(confirmOf('B'));
  const finalized = [];
  const run = pairing.completeSymmetricPairing(state, 'B',
    async () => { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; },
    (teamId) => { finalized.push(teamId); });
  return { state, finalized, run };
}

test('W42 — the exchange throws with only OUR confirm on file: nothing is finalised and the error surfaces', async () => {
  const { state, finalized, run } = catchPathRun({ peerOnFile: false });
  await assert.rejects(run, /ECONNREFUSED/, 'the operator must be told this pairing did not work');
  assert.deepEqual(finalized, [], 'and the pairing is never handed to finalize');
  assert.equal(state.readyToTrust('B'), false);
  const row = state.getPending('B');
  assert.ok(row, 'the pending row survives, so the same button is a safe retry');
  assert.equal(row.confirmedByMe, true);
  assert.equal(!!row.peerRecord, false);
});

test('W43 — and with THEIR confirm already on file the same failure finalises exactly once, silently', async () => {
  const { state, finalized, run } = catchPathRun({ peerOnFile: true });
  await run;
  assert.deepEqual(finalized, ['B'], 'one call, for the team whose confirms are both in');
  assert.ok(state.finalizeTrust('B', 'discovery', () => true),
    'and the row really was complete — this is not a finalize that would have been refused');
});

/**
 * W5k drives the REAL `retryConfirmedPairings` out of index.ts, because W5h/W5i drive a twin.
 *
 * A twin written in the test file proves the SHAPE is right and nothing about the function that
 * ships — the same lesson t-924's W8b cost, where a detector verified its own copy of a walker.
 * So the production loop is sliced by name and given a real `PairingState`, a real pending row and
 * a transport I control.
 */
const RETRY_SOURCE = sliceFunctions(['teamPairingContinuationAllowed', 'retryConfirmedPairings']);

function mountRetry({ teams = { peerComm: true }, rows = [], reply = confirmOf('A'),
  throwOn = null, current = true } = {}) {
  const parked = [];
  let holds = 0;
  const state = new pairing.PairingState();
  // t-940 R3/M3: one host per row, so `dialled` says WHICH row was dialled and not merely how many.
  rows.forEach((row, i) => {
    state.recordHandshake(handshakeOf(row.id), `10.0.0.${i + 1}`, 53318);
    if (row.confirm) state.confirmLocally(row.id);
    if (row.peerRecord) state.recordPeerConfirm(confirmOf(row.id));
  });
  const dialled = [];
  const log = [];
  const finalized = [];
  const context = createIndexContext({
    teamLink: { ensureSelf: () => ({ team_id: 'SELF', fingerprint: 'SELFFP', pubkey: 'SELFPK' }) },
    pendingAwaitingOurConfirm: pairing.pendingAwaitingOurConfirm,
    teamPairing: state,
    currentTeamPort: 53318,
    readConfig: () => ({ teams }),
    hive: { appendLog: (row) => log.push(row) },
    signOwnConfirm: () => ({ kind: 'confirm', team_id: 'SELF', sig: 'OURS' }),
    requestPairingConfirm: async (host, port) => {
      dialled.push(`${host}:${port}`);
      if (throwOn && dialled.length === throwOn) throw new Error('connect ECONNREFUSED');
      // t-940 R3/M3: park a dial so the operator can act DURING the await, which is the only way
      // to reproduce a cancellation landing inside the loop.
      if (holds > 0) { holds -= 1; await new Promise((resolve) => { parked.push(resolve); }); }
      return reply;
    },
    finalizeAndPinIfReady: (teamId) => { finalized.push(teamId); },
    Date, console
  });
  vm.runInContext(`${transpile(RETRY_SOURCE)}\nglobalThis.__retry = retryConfirmedPairings;`, context);
  return { run: () => vm.runInContext('__retry', context)(undefined, () => current),
    state, dialled, log, finalized,
    /** Park the next `n` dials, so the loop is suspended where the operator can act. */
    park: (n = 1) => { holds += n; },
    /** Let the oldest parked dial go and give the queue a turn. */
    release: async () => { parked.shift()?.(); await new Promise((r) => setTimeout(r, 0)); } };
}

test('W5k — the REAL beat loop: it dials only the rows this operator confirmed and completes them', async () => {
  const m = mountRetry({ rows: [{ id: 'A', confirm: true }] });
  assert.equal(await m.run(), true);
  assert.deepEqual(m.dialled, ['10.0.0.1:53318'], 'exactly one dial for one outstanding row');
  assert.deepEqual(m.finalized, ['A'], 'and the pairing is handed to the one path that pins');
  assert.deepEqual(m.log.map((r) => r.kind), ['team-pairing-completed-by-beat']);
});

test('W5l — it leaves alone what is not its business, and stops when the operator says stop', async () => {
  // Not confirmed by this operator: their click is what is missing, not our confirm.
  const unconfirmed = mountRetry({ rows: [{ id: 'A', confirm: false }] });
  assert.equal(await unconfirmed.run(), false);
  assert.deepEqual(unconfirmed.dialled, []);
  // Already holds the peer's record: nothing of ours is outstanding.
  const complete = mountRetry({ rows: [{ id: 'A', confirm: true, peerRecord: true }] });
  assert.equal(await complete.run(), false);
  assert.deepEqual(complete.dialled, []);
  // The emergency stop still wins, read live: it means "stop talking to other machines now".
  const stopped = mountRetry({ teams: { peerComm: true, emergencyStop: true }, rows: [{ id: 'A', confirm: true }] });
  assert.equal(await stopped.run(), false);
  assert.deepEqual(stopped.dialled, []);
  // t-940 R2 (Ryan): `peerComm` does NOT stop it, and that is the fix. It ships false and is
  // granted BY a completed pairing, so gating the completion of a pairing on it is a circle —
  // with the shipped defaults and one direction broken he measured the pair ending 0/1.
  for (const teams of [{ peerComm: false }, {}]) {
    const fresh = mountRetry({ teams, rows: [{ id: 'A', confirm: true }] });
    assert.equal(await fresh.run(), true, `a fresh machine (${JSON.stringify(teams)}) must still finish its pairing`);
    assert.deepEqual(fresh.dialled, ['10.0.0.1:53318']);
    assert.deepEqual(fresh.finalized, ['A']);
  }
  // A layer that was replaced mid-beat dials nothing further.
  const stale = mountRetry({ rows: [{ id: 'A', confirm: true }], current: false });
  assert.equal(await stale.run(), false);
  assert.deepEqual(stale.dialled, []);
});

test('W5m — a refused dial is not an error, and a reply for another key is refused', async () => {
  const refused = mountRetry({ rows: [{ id: 'A', confirm: true }], throwOn: 1 });
  assert.equal(await refused.run(), false, 'still unreachable: the row simply keeps waiting');
  assert.deepEqual(refused.finalized, []);
  assert.equal(refused.state.getPending('A').confirmedByMe, true, 'and the click is not thrown away');
  // A validly-shaped confirm for a DIFFERENT key must not be recorded against this pending row.
  const rekeyed = mountRetry({ rows: [{ id: 'A', confirm: true }],
    reply: { ...confirmOf('A'), fingerprint: 'REKEYED' } });
  assert.equal(await rekeyed.run(), false);
  assert.deepEqual(rekeyed.finalized, []);
  // And a peer that is not ready answers 'pending', which is not news.
  const waiting = mountRetry({ rows: [{ id: 'A', confirm: true }], reply: { kind: 'pending' } });
  assert.equal(await waiting.run(), false);
  assert.deepEqual(waiting.finalized, []);
});

// ---------------------------------------------------------------------------------------------
// GROUP 2 — ONE TEAM, ONE CONTROL. The snapshot the sidebar renders.
// ---------------------------------------------------------------------------------------------

const SNAPSHOT_SOURCE = sliceFunctions(['teamsSnapshot']);

function snapshotWith({ candidates = [], pending = [], peers = {} }) {
  const context = createIndexContext({
    teamLink: {
      ensureSelf: () => ({ team_id: 'SELF', fingerprint: 'SELFFP', team_name: 'me', host_name: 'here' }),
      currentCodename: () => 'Loyal Teapot',
      listPeers: () => peers,
      peerHasValidRoleConfirmation: () => false
    },
    teamPairing: { listCandidates: () => candidates, listPending: () => pending },
    teamsStopFailure: null,
    teamsStartFailure: null,
    currentTeamPort: 53318,
    readConfig: () => ({ teams: { peerComm: true, autoRoute: false } }),
    listTeamLanInterfaces: () => [],
    teamStatus: null,
    teamOffload: null,
    teamConvergence: null,
    teamFirewall: null,
    Date
  });
  vm.runInContext(`${transpile(SNAPSHOT_SOURCE)}\nglobalThis.__snap = teamsSnapshot;`, context);
  return vm.runInContext('__snap()', context);
}

const candidateRow = (over = {}) => ({ team_id: 'A', codename: 'Graceful Chili', os: 'win',
  fingerprint: FP.A, host: '10.0.0.1', port: 53318, team_protocol: 1, lastSeen: 1, ...over });
const pendingRow = (over = {}) => ({ team_id: 'A', fingerprint: FP.A, codename: 'Graceful Chili',
  os: 'win', confirmedByMe: false, peerRecord: confirmOf('A'), ...over });

test('W6 — a team that is mid-ceremony is listed ONCE, in the block that can finish it', () => {
  const snap = snapshotWith({ candidates: [candidateRow()], pending: [pendingRow()] });
  assert.deepEqual(snap.candidates, [], 'a pending team must not also be offered as a fresh candidate');
  assert.equal(snap.pending.length, 1);
  assert.equal(snap.pending[0].hasPeerRecord, true);
});

test('W7 — the same team_id on a DIFFERENT key is still a candidate (the dedupe is not by id alone)', () => {
  const snap = snapshotWith({ candidates: [candidateRow({ fingerprint: 'REKEYED' })], pending: [pendingRow()] });
  assert.deepEqual(snap.candidates.map((c) => c.fingerprint), ['REKEYED'],
    'a team_id that comes back on another key is a different identity and must stay visible');
});

test('W8 — with nothing in flight the Discovered list is untouched', () => {
  const snap = snapshotWith({ candidates: [candidateRow()] });
  assert.deepEqual(snap.candidates.map((c) => c.team_id), ['A']);
  assert.deepEqual(snap.pending, []);
});

// ---------------------------------------------------------------------------------------------
// GROUP 3 — NO PHANTOM PERMISSION. "QUITALO MALDITA SEA."
// ---------------------------------------------------------------------------------------------

const LOOKUP_SOURCE = sliceFunctions(['findPeerByLabel']);
const lookup = (() => {
  const context = createIndexContext({});
  vm.runInContext(`${transpile(LOOKUP_SOURCE)}\nglobalThis.__find = findPeerByLabel;`, context);
  return (peers, label) => vm.runInContext('__find', context)(peers, label);
})();

const pairedPeer = (over = {}) => ({ team_id: 'A', team_name: 'A team', codename: 'Graceful Chili',
  host_name: 'winbox', fingerprint: FP.A, pubkey: 'A-PK', role: 'normal',
  orchestrationConsent: false, ...over });

test('W9 — a paired peer answers to its name whatever its per-peer consent says', () => {
  const peers = { A: pairedPeer() };
  for (const label of ['Graceful Chili', 'graceful chili', 'A', 'winbox', 'A team']) {
    assert.equal(lookup(peers, label)?.team_id, 'A', `"${label}" must resolve to the paired team`);
  }
  assert.equal(lookup(peers, 'nobody'), null);
  // And with consent ON nothing changes: this function is about identity, not permission.
  assert.equal(lookup({ A: pairedPeer({ orchestrationConsent: true }) }, 'Graceful Chili')?.team_id, 'A');
});

/**
 * The call sites, pinned through the AST.
 *
 * WHAT THIS MEASURES AND WHAT IT DOES NOT: it reads the two places that decide a message's
 * recipient and asserts that neither of them narrows the answer with `orchestrationConsent`. That
 * is a claim about the SOURCE, not about a running send — the behaviour above is measured on
 * `findPeerByLabel`, and what a re-introduced filter would look like is exactly this: a condition
 * added back at the call site, where W9 cannot see it. Stated so the pin is read for what it is.
 */
/**
 * The CODE of a node, with its prose removed.
 *
 * Needed, and it is the kind of thing a text pin gets wrong: the send path's comment explains where
 * the permission still IS enforced (`drainOffloadPeer`'s `permission_current`), so it names the very
 * identifier the pin forbids. A pin that reads comments would be measuring whether the fix is
 * explained, not whether it is in force.
 */
const codeOf = (node) => ts.transpileModule(node.getText(SOURCE_FILE), { compilerOptions: {
  target: ts.ScriptTarget.ES2022, removeComments: true } }).outputText;

function findNode(finder) {
  let hit = null;
  const visit = (node) => { if (!hit) { const found = finder(node); if (found) hit = found; } ts.forEachChild(node, visit); };
  ts.forEachChild(SOURCE_FILE, visit);
  return hit;
}

test('W10 — the send path no longer refuses a paired team by permission', () => {
  // The IMPLEMENTATION, not the `teamSendMessage = null` that `stopTeamLink` also writes: the
  // right-hand side has to be the function, or this pin would pass over a one-word statement.
  const node = findNode((n) => ts.isBinaryExpression(n) && ts.isIdentifier(n.left)
    && n.left.text === 'teamSendMessage' && ts.isArrowFunction(n.right) ? n.right : null);
  assert.ok(node, 'teamSendMessage must still be assigned a function in startTeamLink');
  const assignment = codeOf(node);
  assert.ok(/no paired team answers to/.test(assignment), 'and it is the real send path');
  assert.equal(/orchestrationConsent/.test(assignment), false,
    'the send path must not gate a message on a per-peer permission again');
  assert.equal(/not allowed to coordinate|coordinate work/.test(assignment), false,
    'the refusal the operator could not act on must stay deleted');
  // The two refusals it DOES keep are machine-wide switches that exist on screen.
  assert.ok(/emergencyStop/.test(assignment) && /peerComm/.test(assignment));
});

test('W11 — the routing extension resolves a paired team by identity, and asks for no refusal hook', () => {
  const call = findNode((node) => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression) && node.expression.text === 'createTaskRouteExtension' ? node : null);
  assert.ok(call, 'createTaskRouteExtension must still be wired in index.ts');
  const deps = call.arguments[0];
  assert.ok(ts.isObjectLiteralExpression(deps));
  const prop = (name) => deps.properties.find((p) => p.name && p.name.getText(SOURCE_FILE) === name);
  const resolve = prop('resolvePeer');
  assert.ok(resolve, 'resolvePeer must still be passed');
  assert.equal(/orchestrationConsent/.test(codeOf(resolve)), false,
    'resolving WHO a label means must not depend on a permission');
  assert.equal(prop('peerRefusal'), undefined,
    'the per-peer refusal hook existed only to name that permission');
});

test('W12 — WORK is still gated: the per-envelope consent check at dispatch is untouched', () => {
  const offload = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/offload.ts'), 'utf8');
  assert.match(offload, /permission_current:[^\n]*peer\.orchestrationConsent === true/,
    'removing the message gate must not have removed the one that decides whether WORK leaves');
});

// ---------------------------------------------------------------------------------------------
// GROUP 4 — "BUSCAR EQUIPOS". The button that did not exist.
// ---------------------------------------------------------------------------------------------

const SCAN_SOURCE = sliceFunctions(['teamDialingAllowed', 'teamPairingContinuationAllowed',
  'teamHandshakeAt', 'runTeamSweep', 'retryConfirmedPairings', 'runPresenceBeatOnce', 'teamsScanNow']);

function mountScan({ teams = { peerComm: true, discovery: true }, open = ['10.0.0.7'],
  peers = {}, candidates = [], announces = true, discoveryUp = true,
  // t-940 R1: a real PairingState, so the BEAT can be driven over real pending rows.
  pairingState = null, confirmReply = confirmOf('A') } = {}) {
  const log = [];
  const added = [];
  const confirmDials = [];
  const finalized = [];
  let connects = 0;
  let broadcasts = 0;
  let announced = 0;
  let sweeps = 0;
  const parked = [];
  let holds = 0;
  const context = createIndexContext({
    teamLink: {
      listPeers: () => peers,
      ensureSelf: () => ({ team_id: 'SELF', fingerprint: 'SELFFP', pubkey: 'SELFPK' }),
      markPeerAddress: () => true,
      currentCodename: () => 'Loyal Teapot'
    },
    pendingAwaitingOurConfirm: pairing.pendingAwaitingOurConfirm,
    teamPairing: pairingState ?? {
      listCandidates: () => candidates,
      listPending: () => [],
      onAnnounce: (a, host) => { added.push(a.team_id); candidates.push({ team_id: a.team_id, host }); }
    },
    signOwnConfirm: () => ({ kind: 'confirm', team_id: 'SELF', sig: 'OURS' }),
    requestPairingConfirm: async (host, port) => { confirmDials.push(`${host}:${port}`); return confirmReply; },
    finalizeAndPinIfReady: (teamId) => { finalized.push(teamId); },
    teamDiscovery: discoveryUp ? { announceNow: () => { announced += 1; return announces; } } : null,
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } },
    teamPeerSeen: new Map(),
    teamProbeState: new Map(),
    teamLastSweepMs: null,
    currentTeamPort: 53318,
    readConfig: () => ({ teams }),
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => { log.push(row); if (row.kind === 'team-sweep') sweeps += 1; } },
    listTeamLanInterfaces: () => [{ name: 'eth0', address: '10.0.0.5', netmask: '255.255.255.0' }],
    planScan: scanPlan.planScan,
    SCAN_CONCURRENCY_PER_INTERFACE: scanPlan.SCAN_CONCURRENCY_PER_INTERFACE,
    SCAN_PROBE_TIMEOUT_MS: scanPlan.SCAN_PROBE_TIMEOUT_MS,
    probeAll: (targets, options) => probe.probeAll(targets, { ...options,
      connect: async (target) => { connects += 1; return open.includes(target.host); } }),
    shouldProbe: heartbeat.shouldProbe,
    applyProbe: heartbeat.applyProbe,
    HEARTBEAT_FRESH_MS: heartbeat.HEARTBEAT_FRESH_MS,
    sweepDue: sweepBeat.sweepDue,
    replyIsPinnedPeer: sweepBeat.replyIsPinnedPeer,
    isIdentityConflict: sweepBeat.isIdentityConflict,
    peerProbeTarget: sweepBeat.peerProbeTarget,
    candidateFromHandshake: sweepBeat.candidateFromHandshake,
    HANDSHAKE_TIMEOUT_MS: sweepBeat.HANDSHAKE_TIMEOUT_MS,
    HANDSHAKE_CONCURRENCY: sweepBeat.HANDSHAKE_CONCURRENCY,
    signOwnHandshake: (self) => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint, sig: 'OURS' }),
    pinnedIdentityConflict: () => null,
    requestHandshake: async () => {
      if (holds > 0) { holds -= 1; await new Promise((resolve) => { parked.push(resolve); }); }
      return handshakeOf('A');
    },
    setTimeout, clearTimeout, AbortController, console, Date
  });
  vm.runInContext(`${transpile(SCAN_SOURCE)}\nglobalThis.__scan = teamsScanNow;`, context);
  return {
    scan: () => vm.runInContext('__scan()', context),
    beat: () => vm.runInContext('runPresenceBeatOnce()', context),
    confirmDials, finalized,
    park: (n = 1) => { holds += n; },
    release: async () => { parked.shift()?.(); await new Promise((r) => setTimeout(r, 0)); },
    counts: () => ({ connects, broadcasts, announced, sweeps }),
    lastSweepMs: () => vm.runInContext('teamLastSweepMs', context),
    inFlight: () => vm.runInContext('teamScanRunning', context),
    log
  };
}

test('W13 — one press sweeps the /24, says hello, and answers with what it found', async () => {
  const m = mountScan();
  const result = await m.scan();
  assert.equal(result.ok, true);
  assert.equal(result.announced, true, 'the multicast hello is half of looking');
  assert.equal(result.found, 1, 'the team that answered was not on the list before');
  assert.equal(result.candidates, 1);
  const counts = m.counts();
  assert.equal(counts.sweeps, 1, 'exactly one sweep per press');
  assert.ok(counts.connects > 200, `a /24 was actually knocked on (${counts.connects} connects)`);
  assert.ok(counts.broadcasts >= 1, 'the sidebar is republished with the list the press filled');
});

test('W14 — it stamps the sweep clock, so the automatic beat does not immediately repeat it', async () => {
  const m = mountScan();
  assert.equal(m.lastSweepMs(), null);
  await m.scan();
  const stamped = m.lastSweepMs();
  assert.equal(typeof stamped, 'number');
  assert.equal(sweepBeat.sweepDue(stamped, stamped + 1000), false,
    'a manual sweep IS a sweep: the five-minute clock restarts from it');
});

test('W15 — a second press joins the scan in flight instead of starting a second /24', async () => {
  const m = mountScan();
  m.park(1);
  const first = m.scan();
  await new Promise((r) => setTimeout(r, 0));
  const second = m.scan();
  await m.release();
  const [a, b] = [await first, await second];
  assert.equal(a.ok && b.ok, true);
  assert.equal(a.joined, undefined, 'the press that started it did not join anything');
  assert.equal(b.joined, true, 'the second press is told it joined, and gets the real result');
  assert.equal(b.found, a.found);
  assert.equal(m.counts().sweeps, 1, 'one sweep, not two');
  assert.equal(m.inFlight(), null, 'the in-flight handle is released when the scan ends');
});

test('W16 — the emergency stop refuses the press, and nothing is dialled', async () => {
  const m = mountScan({ teams: { peerComm: true, emergencyStop: true, discovery: true } });
  const result = await m.scan();
  assert.equal(result.ok, false);
  assert.match(result.error, /emergency stop/);
  assert.deepEqual([m.counts().connects, m.counts().announced, m.counts().sweeps], [0, 0, 0]);
});

test('W17 — peer communication off refuses by name, and an ABSENT switch is off (t-926)', async () => {
  for (const teams of [{ peerComm: false }, {}]) {
    const m = mountScan({ teams });
    const result = await m.scan();
    assert.equal(result.ok, false);
    assert.match(result.error, /peer communication is off/);
    assert.equal(m.counts().connects, 0);
  }
});

test('W18 — a layer whose discovery socket is down does not claim it said hello', async () => {
  const m = mountScan({ discoveryUp: false });
  const result = await m.scan();
  assert.equal(result.ok, true, 'the sweep half still runs; TCP does not need the announce socket');
  assert.equal(result.announced, false);
  assert.equal(m.counts().sweeps, 1);
});

test('W19 — Discovery.announceNow is false before start and after stop (no hello over a dead socket)', () => {
  const discovery = new discoveryModule.Discovery({
    port: 53318, os: 'linux', selfFacts: () => ({ team_id: 'SELF', pubkey: 'PK', fingerprint: 'FP' }),
    currentCodename: () => 'Loyal Teapot', interfaces: () => [], onAnnounce: () => {}, staticPeers: []
  });
  assert.equal(discovery.announceNow(), false, 'a layer that never started has no hello to send');
});

// ---------------------------------------------------------------------------------------------
// GROUP 5 — THE SCREEN. Every defect above was reported as something a person could not see.
// ---------------------------------------------------------------------------------------------

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const EN = require('../src/renderer/src/i18n/locales/en.json');

/** The real translator over the real en.json: a missing key or a dropped {{var}} shows up as text. */
function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

let rendered = null;
const STUBS = require('./teamsSidebarSectionStubs.cjs').teamsSidebarSectionStubs({
  'react-i18next': { useTranslation: () => ({ t: translate }) },
  '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: rendered }) }
});

const TeamsSidebarSection = (() => {
  const file = path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.TeamsSidebarSection;
})();

const screen = (next) => { rendered = next; return renderToStaticMarkup(React.createElement(TeamsSidebarSection)); };
const baseSnapshot = { enabled: true, self: { team_id: 'SELF', codename: 'Loyal Teapot', fingerprint: 'SELFFP' },
  discovery: { on: true, port: 53318, interfaces: [{ name: 'eth0', address: '10.0.0.5' }] } };

test('U1 — an incoming request is a REQUEST on screen: named, asked, and answerable with Accept', () => {
  const html = screen({ ...baseSnapshot, pending: [{ team_id: 'A', fingerprint: FP.A,
    codename: 'Graceful Chili', os: 'win', confirmedByMe: false, hasPeerRecord: true }] });
  assert.match(html, /data-teams-pair-requests/, 'the block exists and is labelled');
  assert.match(html, /Pairing requests/);
  assert.match(html, /Graceful Chili[^<]*wants to pair with this machine/,
    'the sentence the operator said they never saw, with the machine named in it');
  assert.match(html, /data-team-pair-accept="A"[\s\S]*?Accept/, 'the verb is Accept, not Pair');
  assert.match(html, /data-team-pair-ignore="A"/, 'and Ignore, which is the other half of the ask');
  assert.doesNotMatch(html, /\{\{/, 'every placeholder is filled');
});

test('U2 — our own half is not an Accept: there is nothing here for this operator to agree to', () => {
  const html = screen({ ...baseSnapshot, pending: [{ team_id: 'A', fingerprint: FP.A,
    codename: 'Graceful Chili', os: 'win', confirmedByMe: true, hasPeerRecord: false }] });
  assert.match(html, /data-teams-pair-waiting/);
  assert.doesNotMatch(html, /data-team-pair-accept/, 'we already confirmed; there is no request here');
  assert.match(html, /Waiting for the other side to confirm/);
  assert.match(html, /Try again/, 'the button is a retry for a reply that never came');
});

test('U3 — one team, one control: a team being paired is not ALSO offered as a fresh candidate', () => {
  // Built through the REAL `teamsSnapshot`, then rendered: the two lists are produced by the same
  // code production runs, so this measures the screen the operator was looking at when they
  // reported pressing "Emparejar" over and over on rows that were the same machine.
  const produced = snapshotWith({ candidates: [candidateRow()], pending: [pendingRow()] });
  const html = screen({ ...JSON.parse(JSON.stringify(produced)), self: baseSnapshot.self,
    discovery: baseSnapshot.discovery });
  assert.equal((html.match(/data-team-pair="A"/g) ?? []).length, 1,
    'exactly ONE pairing control for one machine');
  assert.match(html, /data-teams-pair-requests/, 'and it is the one that can finish the ceremony');
});

test('U4 — "Search for teams" is on screen, and not only when the list is empty', () => {
  const full = screen({ ...baseSnapshot,
    candidates: [{ team_id: 'A', codename: 'Graceful Chili', os: 'win', fingerprint: FP.A }] });
  assert.match(full, /data-teams-scan-now/, 'a found machine is no reason to stop being able to look');
  assert.match(full, /Search for teams/);
  const empty = screen({ ...baseSnapshot, candidates: [] });
  assert.match(empty, /data-teams-scan-now/);
});

test('U5 — all four locales carry the new strings, with their placeholders intact', () => {
  const KEYS = ['requestsTitle', 'wantsToPair', 'acceptButton', 'ignoreButton', 'waitingTitle', 'retryButton'];
  for (const file of ['en.json', 'es-AR.json', 'ar.json', 'zh-CN.json']) {
    const teams = require(`../src/renderer/src/i18n/locales/${file}`).teams;
    for (const key of KEYS) {
      assert.equal(typeof teams.pending[key], 'string', `${file} teams.pending.${key}`);
      assert.ok(teams.pending[key].trim().length > 0, `${file} teams.pending.${key} is empty`);
    }
    // t-651: the codename is data and never passes through t(), so the name is rendered beside
    // this phrase rather than interpolated into it. What each locale must NOT do is carry a
    // placeholder that nothing fills.
    assert.equal(teams.pending.wantsToPair.includes('{{'), false,
      `${file} wantsToPair takes no placeholder: the machine's name is rendered next to it`);
    for (const key of ['scanButton', 'scanRunning', 'scanDone', 'scanFailed']) {
      assert.equal(typeof teams[key], 'string', `${file} teams.${key}`);
    }
    assert.ok(teams.scanDone.includes('{{found}}') && teams.scanDone.includes('{{candidates}}'),
      `${file} scanDone must report the numbers, not merely that it ended`);
    assert.ok(teams.scanFailed.includes('{{error}}'), `${file} scanFailed must carry the reason`);
  }
});

// ---------------------------------------------------------------------------------------------
// GROUP 6 — WHAT WAS TEXT BECOMES ACTION, OR GOES. (god's decisions 4, 5 and 6.)
//
// "quita todo el texto de la seccion Equipos en la barra lateral, jamas te di autorizacion de
// escribir el capitulo 1 de moby dick en la app, 400000 lineas de instrucciones PARA FUNCIONES QUE
// NO FUNCIONAN" — and, about the twelve policy switches: "ME PONES 500000000 CONTROLES DE POLITICAS
// Y NINGUNO HACE NADA".
// ---------------------------------------------------------------------------------------------

const firewall = loadTs('src/main/teamlink/firewall.ts');

test('W21 — the firewall rule covers every profile, in the app AND in the installer', () => {
  const [del, udp, tcp] = firewall.ruleCommands('C:\\\\MSPC\\\\app.exe', 53318);
  assert.deepEqual(del.slice(0, 4), ['advfirewall', 'firewall', 'delete', 'rule']);
  for (const add of [udp, tcp]) {
    assert.ok(add.includes('profile=any'), 'Windows puts a new LAN on Public by default');
    assert.equal(add.some((a) => a.startsWith('profile=') && a !== 'profile=any'), false);
  }
  // The installer writes the same rule; an app that repairs what the installer got wrong is a
  // product that only works on the second launch.
  const nsh = fs.readFileSync(path.join(ROOT, 'build/installer.nsh'), 'utf8');
  assert.equal((nsh.match(/profile=any/g) ?? []).length, 2, 'UDP and TCP, both on every profile');
  assert.doesNotMatch(nsh, /profile=private,domain/);
});

test('W22 — the verdict is measured against the profiles this machine is actually on', () => {
  // The old rule on the operator's own machine: allowed on Private+Domain, LAN on Public. It was
  // reported as covered, and inbound TCP never arrived — which is why the pairing handshake from
  // the other computer never reached it.
  assert.deepEqual(firewall.lanProfiles({ Ethernet: 'Public' }, ['Ethernet']), ['Public']);
  assert.deepEqual(firewall.lanProfiles({ Ethernet: 'Private' }, ['Ethernet']), ['Private']);
  assert.deepEqual(firewall.lanProfiles({ Ethernet: 'DomainAuthenticated' }, ['Ethernet']), ['Domain']);
  // A category we could not read is judged exactly as before, not guessed at.
  assert.deepEqual(firewall.lanProfiles({}, ['Ethernet']), ['Private']);
  assert.equal(firewall.coversProfiles('Any', ['Public']), true);
  assert.equal(firewall.coversProfiles('Domain, Private', ['Public']), false,
    'the rule we used to create does not apply to a Public network');
  assert.equal(firewall.coversProfiles('Domain, Private, Public', ['Public', 'Private']), true);
});

test('W23 — an old Private+Domain rule on a Public LAN now reads as missing, and Any covers it', () => {
  const rule = (profile) => ({ direction: 'Inbound', enabled: 'True', action: 'Allow', profile,
    protocol: 'UDP', localPort: '53318', program: 'C:\\\\app.exe' });
  const probe = (profile) => ({ oursOk: true, appOk: true, profilesOk: true,
    ours: [rule(profile), { ...rule(profile), protocol: 'TCP' }], app: [],
    profiles: [{ alias: 'Ethernet', category: 'Public' }] });
  const old = firewall.evaluateFirewall(probe('Domain, Private'), 'C:\\\\app.exe', ['Ethernet'], 53318);
  assert.equal(old.status, 'missing', 'a rule that does not apply to this network lets nothing in');
  assert.deepEqual(old.publicNetworks, ['Ethernet'], 'and the Public network is still worth naming');
  const now = firewall.evaluateFirewall(probe('Any'), 'C:\\\\app.exe', ['Ethernet'], 53318);
  assert.equal(now.status, 'ok', 'the rule this build creates reaches it');
  assert.deepEqual(now.publicNetworks, [], 'so there is nothing to tell anyone to go and change');
});

test('W24 — the sidebar has no paragraphs left: what was explained is done or gone', () => {
  const html = screen({ ...baseSnapshot, candidates: [], peers: [],
    sweep: { interfaces: ['eth0'], skipped: [], partial: true, interrupted: null },
    firewall: { status: 'missing', publicNetworks: [], repair: null, port: 53318 } });
  for (const gone of [
    'Only mark it private if it is your home or office network',   // firewall.publicBody
    'Or by hand: Settings',                                        // firewall.publicHowTo
    'Windows Security Alert',                                      // firewall.nativePrompt
    'The rule covers private and work networks only',              // firewall.missingBody
    'Both computers need Teams switched on',                       // noCandidatesBoth (if present)
    'later'                                                        // detailMoreLater's tail
  ]) {
    assert.equal(html.includes(gone), false, `the sidebar still carries: ${gone}`);
  }
  // What is left of the firewall notice: the state, and the button that changes it.
  assert.match(html, /data-teams-firewall="missing"/);
  assert.match(html, /data-teams-firewall-fix/);
  assert.equal(html.includes('data-teams-firewall-public'), false,
    'the "mark this network as private" branch is gone with the rule that made it necessary');
  // The empty list is one line and a button, not a checklist.
  assert.match(html, /data-teams-no-candidates/);
  assert.equal(html.includes('data-teams-announcing'), false);
  assert.match(html, /data-teams-scan-now/);
  // And the standing /24 coverage paragraph is not on the permanent surface any more.
  assert.equal(html.includes('data-teams-sweep-reach'), false,
    'coverage belongs to the moment someone asked this machine to look');
});

test('W25 — the automatic-routing switch is gone from both surfaces it appeared on', () => {
  const sidebar = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  const settings = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSettings.tsx'), 'utf8');
  for (const [name, src] of [['the sidebar', sidebar], ['Settings', settings]]) {
    assert.equal(/teams\.toggle\.autoRoute|teams\.autoRouteBadge|toggleAutoRoute/.test(src), false,
      `${name} still renders a control whose only effect was its own badge`);
  }
  // The seven with no consumer are gone from the list; the five with one are not.
  const list = settings.slice(settings.indexOf('const advancedToggles'), settings.indexOf('];', settings.indexOf('const advancedToggles')));
  for (const dead of ['autoRoute', 'autoReturn', 'crossTeamAudit', 'sharedCodeValidation',
    'selfDevelopment', 'autoUpdateCycles']) {
    assert.equal(list.includes(`'${dead}'`), false, `${dead} has no production consumer`);
  }
  for (const real of ['peerComm', 'remoteTaskOut', 'remoteTaskIn', 'artifactTransfer', 'codeTransfer']) {
    assert.ok(list.includes(`'${real}'`), `${real} gates something real and must stay usable`);
  }
  assert.equal(/disabled=\{!\[/.test(settings), false, 'and nothing is rendered as a permanently dead checkbox');
});

test('W26 — no deleted key is still referenced by a component (a t() with no string is the bug)', () => {
  const EN_TEAMS = require('../src/renderer/src/i18n/locales/en.json').teams;
  const files = ['TeamsSidebarSection.tsx', 'TeamsSettings.tsx', 'PairingConfirmDialog.tsx']
    .map((f) => fs.readFileSync(path.join(ROOT, 'src/renderer/src/components', f), 'utf8')).join('\n');
  for (const key of [...Object.keys(EN_TEAMS)].filter((k) => typeof EN_TEAMS[k] === 'string')) {
    void key;   // the forward direction (unused keys) is locale-parity's job, not this one
  }
  for (const m of files.matchAll(/t\('teams\.([a-zA-Z.]+)'/g)) {
    const value = m[1].split('.').reduce((o, k) => (o == null ? o : o[k]), EN_TEAMS);
    assert.equal(typeof value, 'string', `teams.${m[1]} is rendered but no longer exists in en.json`);
  }
});

/**
 * W27 — the BEAT calls the retry. W5k-W5m drive `retryConfirmedPairings` directly and W5h drives a
 * fixture twin, so deleting the call from `runPresenceBeatOnce` reddened nothing: every test
 * measured the loop and none of them measured that anything runs it. (The mutant matrix said so —
 * M30 came back green, which is the whole reason a mutant matrix exists.) This drives the real
 * `runPresenceBeatOnce` over a real `PairingState`.
 */
test('W27 — one beat finishes a pairing this operator confirmed, discovery off or on', async () => {
  for (const teams of [{ peerComm: true, discovery: true }, { peerComm: true, discovery: false }]) {
    const state = new pairing.PairingState();
    state.recordHandshake(handshakeOf('A'), '10.0.0.1', 53318);
    state.confirmLocally('A');
    const m = mountScan({ teams, pairingState: state, open: [] });
    await m.beat();
    assert.deepEqual(m.confirmDials, ['10.0.0.1:53318'],
      `the beat must carry our confirm through the direction that works (discovery: ${teams.discovery})`);
    assert.deepEqual(m.finalized, ['A'], 'and hand the completed pairing to the one path that pins');
  }
});

test('W28 — a beat with nothing outstanding dials no pairing at all', async () => {
  const state = new pairing.PairingState();
  state.recordHandshake(handshakeOf('A'), '10.0.0.1', 53318);   // not confirmed by this operator
  const m = mountScan({ pairingState: state, open: [] });
  await m.beat();
  assert.deepEqual(m.confirmDials, []);
  assert.deepEqual(m.finalized, []);
});

// ---------------------------------------------------------------------------------------------
// GROUP 7 — H2: "IT SAID IT SENT THE MESSAGE." (Ryan, measured through the real queue and drain.)
// ---------------------------------------------------------------------------------------------

const offload = loadTs('src/main/teamlink/offload.ts');

/**
 * The drain, driven directly with a real envelope shape and a `send` I can watch.
 *
 * What Ryan measured at 787b06e08: the IPC returned success, the envelope reached the queue, and
 * `drainOffloadPeer` bounced it with "offload approval missing" — zero sends. Removing the per-peer
 * permission from the send path in t-940's first commit was necessary and not sufficient: the same
 * "no" was waiting one layer down, AFTER the screen had already said the message was sent.
 */
function drainOne(envelope, { emergency_stop = false, peer_comm = true, consent = false } = {}) {
  const sent = [];
  const outcomes = [];
  const peer = { addresses: [{ host: '10.0.0.1', port: 53318 }], pubkey: 'PK', orchestrationConsent: consent };
  const delivery = {
    drainPeer: async (_peerId, _hasAddress, attempt) => { outcomes.push(await attempt(envelope)); }
  };
  return offload.drainOffloadPeer({
    delivery, offload: { snapshot: () => null, beforeDispatch: () => ({ ok: false, reason: 'not-approved' }), markDispatched: () => {} },
    peerId: 'A', peer: () => peer,
    facts: () => ({ layer_current: true, emergency_stop, peer_comm, remote_task_out: true, budget_available: true }),
    send: async (e) => { sent.push(e.type); return { kind: 'acked' }; }
  }).then(() => ({ sent, outcomes }));
}

const messageEnvelope = { type: 'message', correlation_id: 'm1', payload: { body: 'hola' } };
const taskEnvelope = { type: 'task_request', correlation_id: 't1', payload: { card: {} } };

test('W29 — H2: a plain message to a paired team is SENT, with no task approval and no consent', async () => {
  const { sent, outcomes } = await drainOne(messageEnvelope, { consent: false });
  assert.deepEqual(sent, ['message'], 'it actually goes on the wire');
  assert.deepEqual(outcomes, [{ kind: 'acked' }]);
});

test('W30 — H2: the switches that DO have a control still stop it, by name', async () => {
  assert.deepEqual((await drainOne(messageEnvelope, { emergency_stop: true })).sent, []);
  assert.deepEqual((await drainOne(messageEnvelope, { emergency_stop: true })).outcomes,
    [{ kind: 'bounced', reason: 'emergency-stop' }]);
  assert.deepEqual((await drainOne(messageEnvelope, { peer_comm: false })).sent, []);
  assert.match((await drainOne(messageEnvelope, { peer_comm: false })).outcomes[0].reason,
    /peer communication is off/);
});

test('W31 — H2: WORK is untouched — a task with no approval is still refused', async () => {
  const { sent, outcomes } = await drainOne(taskEnvelope, { consent: true });
  assert.deepEqual(sent, [], 'a task envelope with no proposal behind it does not leave');
  assert.deepEqual(outcomes, [{ kind: 'bounced', reason: 'offload approval missing' }]);
});

/**
 * W32 — THE TRANSITION ITSELF: switch off, pairing turns it on, the next route is permitted, and
 * no socket moved.
 *
 * god asked for this after Ryan's R1 pointed out that all nineteen t916f cases stay green with a
 * predicate that is CAPTURED once — they pin the argument, not its liveness, so none of them can
 * tell my fix from the bug it replaces. This composes the three real pieces instead: the real
 * `registerTeamRoutingExtension`, the real `grantOnPair` (the grants a completed pairing writes),
 * and the real `teamTransportShape` (what would and would not rebuild the layer).
 *
 * The sequence is the one that failed on the operator's machines: a fresh machine has `peerComm`
 * off, two people pair, and the very next thing either of them does is send something.
 */
test('W32 — a pairing turns routing on for the NEXT route, with no transport rebuild', () => {
  const { registerTeamRoutingExtension } = loadTs('src/main/teamlink/routing.ts');
  const { grantOnPair } = loadTs('src/main/teamlink/pairGrant.ts');
  const { teamTransportShape } = loadTs('src/main/teamlink/layer.ts');

  // A fresh machine: Teams is on, peer communication is not.
  let config = { enabled: true, port: 53318, discovery: true, peerComm: false };
  const shapeBefore = teamTransportShape(config);

  let hook = null;
  const routed = [];
  registerTeamRoutingExtension({ setRouteExtension: (e) => { hook = e; } },
    () => config.peerComm === true && config.emergencyStop !== true,
    (args) => { routed.push(args.team); return true; },
    () => 'peer communication is off on this machine (Settings > Team)');

  // Before pairing: refused, by name, and nothing reached the extension.
  assert.deepEqual(hook({ team: 'A', message: { body: 'hola' } }),
    { ok: false, reason: 'peer communication is off on this machine (Settings > Team)' });
  assert.deepEqual(routed, []);

  // A pairing completes. This is exactly what `finalizeAndPinIfReady` writes.
  const grant = grantOnPair(config, false);
  assert.ok(grant.granted.includes('peerComm'), 'pairing is what turns it on');
  config = { ...config, ...grant.config };

  // The transport did not change, so t-940's config listener does NOT rebuild the layer — which is
  // the whole reason the gate had to become live. The hook was installed once and is still the
  // same one.
  assert.equal(teamTransportShape(config), shapeBefore,
    'a grant moves no socket: the layer (and the gateway reply in flight) is left alone');

  // And the next route through that SAME hook is permitted.
  assert.equal(hook({ team: 'A', message: { body: 'hola' } }), true);
  assert.deepEqual(routed, ['A'], 'the real extension ran');

  // The emergency stop still wins, live, over the grant a pairing just made.
  config = { ...config, emergencyStop: true };
  assert.equal(hook({ team: 'A', message: { body: 'hola' } }).ok, false);
  assert.deepEqual(routed, ['A'], 'and nothing else reached the extension');
});

/**
 * W33 — THE REAL `pairTeam` records the press BEFORE it dials.
 *
 * W5b-W5d drive the two-machine fixture, whose `press` records the intent itself — a twin, again,
 * and the mutant matrix said so: deleting `pairing.requestPairing(...)` from index.ts reddened
 * nothing, because no case ran index's own pairing entry point. This slices it and gives it a
 * transport that refuses, which is the case the whole fix exists for.
 */
const PAIR_SOURCE = sliceFunctions(['pairTeam']);

function mountPair({ refuse = true } = {}) {
  const state = new pairing.PairingState();
  state.onAnnounce({ team_id: 'A', codename: 'Graceful Chili', os: 'win', fingerprint: FP.A,
    port: 53318, team_protocol: 1 }, '10.0.0.1');
  const dialled = [];
  const context = createIndexContext({
    teamLink: { ensureSelf: () => ({ team_id: 'SELF', fingerprint: 'SELFFP', pubkey: 'SELFPK' }) },
    teamPairing: state,
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } },
    currentTeamPort: 53318,
    resolvePairingSelection: pairing.resolvePairingSelection,
    recordCandidateHandshake: pairing.recordCandidateHandshake,
    completeSymmetricPairing: pairing.completeSymmetricPairing,
    signOwnHandshake: (self) => ({ ...self, sig: 'OURS' }),
    signOwnConfirm: () => ({ kind: 'confirm', team_id: 'SELF', sig: 'OURS' }),
    requestHandshake: async (host, port) => {
      dialled.push(`${host}:${port}`);
      if (refuse) { const e = new Error('connect ECONNREFUSED 10.0.0.1:53318'); e.code = 'ECONNREFUSED'; throw e; }
      return handshakeOf('A');
    },
    requestPairingConfirm: async () => ({ kind: 'pending' }),
    finalizeAndPinIfReady: () => {},
    broadcastTeamsChanged: () => {},
    Date, console
  });
  vm.runInContext(`${transpile(PAIR_SOURCE)}\nglobalThis.__pair = pairTeam;`, context);
  return { pair: (arg) => vm.runInContext('__pair', context)(arg), state, dialled };
}

test('W33 — a refused dial reports the failure and still leaves the operator\'s press on file', async () => {
  const m = mountPair({ refuse: true });
  const out = await m.pair({ team_id: 'A', fingerprint: FP.A });
  assert.equal(out.ok, false, 'the person is told their machine could not reach the other one');
  assert.match(out.error, /ECONNREFUSED/);
  assert.deepEqual(m.dialled, ['10.0.0.1:53318'], 'and it really did try');
  // The point of the whole fix: the click survives the connection that failed.
  assert.equal(m.state.hasRequest('A', FP.A), true,
    'a refused socket must not take the operator\'s decision with it');
  // And it is bound to the identity that was on screen, not to the team_id.
  assert.equal(m.state.hasRequest('A', 'SOME-OTHER-KEY'), false);
});

test('W34 — and a dial that works records it too, then completes the ceremony normally', async () => {
  const m = mountPair({ refuse: false });
  const out = await m.pair({ team_id: 'A', fingerprint: FP.A });
  assert.equal(out.ok, true);
  assert.equal(m.state.getPending('A').confirmedByMe, true, 'the operator confirmed, as always');
});

// ---------------------------------------------------------------------------------------------
// GROUP 8 — R2 (Ryan): the two things that were still wrong at 271d1c38b.
// ---------------------------------------------------------------------------------------------

test('W35 — R2/H1: a FRESH machine (peerComm false, as shipped) still finishes its pairing', async () => {
  // The circle he found: `peerComm` ships false and is granted BY a completed pairing, so a beat
  // that returns at the generic gate can never run the retry that completes one. With one TCP
  // direction broken the pair ended 0/1 — and my own tests could not see it, because the fixture's
  // beat skips the gates and the sliced mounts defaulted `peerComm` to true.
  for (const teams of [{ peerComm: false }, {}, { peerComm: false, discovery: false }]) {
    const state = new pairing.PairingState();
    state.recordHandshake(handshakeOf('A'), '10.0.0.1', 53318);
    state.confirmLocally('A');
    const m = mountScan({ teams, pairingState: state, open: [] });
    await m.beat();
    assert.deepEqual(m.confirmDials, ['10.0.0.1:53318'],
      `a machine with ${JSON.stringify(teams)} must still finish the pairing its operator confirmed`);
    assert.deepEqual(m.finalized, ['A']);
  }
});

test('W36 — R2/H1: and it opens nothing else — no sweep, no probe, on a machine with peerComm off', async () => {
  // The bound on the exception: finishing a confirmed pairing is permitted, and NOTHING else is.
  const state = new pairing.PairingState();
  state.recordHandshake(handshakeOf('A'), '10.0.0.1', 53318);
  state.confirmLocally('A');
  const m = mountScan({ teams: { peerComm: false, discovery: true }, pairingState: state,
    peers: { P: { team_id: 'P', addresses: [{ host: '10.0.0.9', port: 53318 }], fingerprint: 'FP', pubkey: 'PK' } },
    open: ['10.0.0.7'] });
  await m.beat();
  assert.deepEqual(m.finalized, ['A'], 'the pairing completes');
  assert.equal(m.counts().connects, 0, 'and not one address is swept');
  assert.equal(m.counts().sweeps, 0);
  // …and it REACHES THE SCREEN. The beat returns at the generic gate straight after this, so the
  // news has to be published on the way out or the operator watches a pairing complete in silence
  // and goes on pressing the button — which is the whole complaint this card came from.
  assert.ok(m.counts().broadcasts >= 1, 'a pairing that completed under a closed gate is still news');
  // The emergency stop is the switch that still stops even this.
  const state2 = new pairing.PairingState();
  state2.recordHandshake(handshakeOf('A'), '10.0.0.1', 53318);
  state2.confirmLocally('A');
  const halted = mountScan({ teams: { peerComm: true, emergencyStop: true }, pairingState: state2, open: [] });
  await halted.beat();
  assert.deepEqual(halted.confirmDials, []);
  assert.deepEqual(halted.finalized, []);
});

test('W37 — R2/M2: a Block is judged on the profiles this LAN is on, in both directions', () => {
  const rule = (over) => ({ direction: 'Inbound', enabled: 'True', action: 'Allow', profile: 'Any',
    protocol: 'UDP', localPort: '53318', program: 'C:\\\\app.exe', ...over });
  const probe = (app) => ({ oursOk: true, appOk: true, profilesOk: true,
    ours: [rule({}), rule({ protocol: 'TCP' })], app,
    profiles: [{ alias: 'Ethernet', category: 'Public' }] });
  // THE ONE HE REPRODUCED: a Public LAN, our new Any allow, and an enabled Block on Public. The
  // old lookup only ever looked at Private/Domain, so this read `ok` and the notice disappeared
  // over traffic Windows was dropping.
  const blockedOnPublic = firewall.evaluateFirewall(
    probe([rule({ action: 'Block', protocol: 'TCP', profile: 'Public' })]), 'C:\\\\app.exe', ['Ethernet'], 53318);
  assert.equal(blockedOnPublic.status, 'blocked');
  // THE MIRROR: a Private-only Block on a Public LAN applies to nothing here, and saying `blocked`
  // would send someone hunting a rule that is not in their way.
  const blockedElsewhere = firewall.evaluateFirewall(
    probe([rule({ action: 'Block', protocol: 'TCP', profile: 'Private' })]), 'C:\\\\app.exe', ['Ethernet'], 53318);
  assert.equal(blockedElsewhere.status, 'ok');
  // And the case that always worked keeps working: a Private LAN with a Private Block.
  const privateLan = { oursOk: true, appOk: true, profilesOk: true,
    ours: [rule({}), rule({ protocol: 'TCP' })],
    app: [rule({ action: 'Block', protocol: 'TCP', profile: 'Domain, Private' })],
    profiles: [{ alias: 'Ethernet', category: 'Private' }] };
  assert.equal(firewall.evaluateFirewall(privateLan, 'C:\\\\app.exe', ['Ethernet'], 53318).status, 'blocked');
});

test('W38 — R2: no "later phases" heading, and no manual firewall steps in any state', () => {
  const LOCALES = ['en.json', 'es-AR.json', 'ar.json', 'zh-CN.json'];
  // (1) The human forbade UI about phases that do not exist. The section still has five working
  // controls, so it keeps a heading — a neutral, short one.
  const BANNED_HEADING = [/later phases/i, /fases futuras/i, /مراحل لاحقة/, /后续阶段/];
  for (const file of LOCALES) {
    const teams = require(`../src/renderer/src/i18n/locales/${file}`).teams;
    assert.ok(teams.advancedTitle.trim().length > 0, `${file} still names the section`);
    for (const banned of BANNED_HEADING) {
      assert.equal(banned.test(teams.advancedTitle), false,
        `${file} advancedTitle still promises a later phase: ${teams.advancedTitle}`);
    }
    // (2) "Failed" and "unverified" were paragraphs of manual instructions. The rule is that this
    // app never sends a person to configure their own network: one line of state, and the
    // one-click button that does the work.
    for (const key of ['failed', 'unverified']) {
      const value = teams.firewall[key];
      assert.ok(value.trim().length > 0, `${file} firewall.${key}`);
      assert.equal(/\{\{port\}\}/.test(value), false, `${file} firewall.${key} still quotes a port to open`);
      // Instructions, not words: each of these is a step the sentence used to hand the person.
      for (const manual of [/administrator can allow/i, /administrador puede permitir/i,
        /Defender/i, /restart Teams/i, /reiniciá Teams/i, /重新启动 Teams/, /أعد تشغيل/]) {
        assert.equal(manual.test(value), false, `${file} firewall.${key} still asks for a manual step: ${value}`);
      }
    }
  }
  // And the component no longer passes a port into a sentence that has nowhere to put one.
  const tsx = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  assert.equal(tsx.includes("t('teams.firewall.failed', { port: firewall.port })"), false);
  assert.match(tsx, /t\('teams\.firewall\.failed'\)/);
  // The rendered surface carries the state and the button, and no instructions.
  const html = screen({ ...baseSnapshot, candidates: [],
    firewall: { status: 'missing', publicNetworks: [], repair: 'failed', port: 53318 } });
  assert.match(html, /Windows did not add the rule\./);
  assert.match(html, /data-teams-firewall-fix/);
  // Not the word "administrator" — the BUTTON says it asks for administrator permission once, and
  // that is a description of what pressing it does, not a chore handed to the person. What must be
  // gone is the sentence that told them to go and do it themselves.
  assert.equal(/An administrator can allow|Windows Defender Firewall/i.test(html), false,
    'the sidebar still tells someone to configure their own firewall');
});

// ---------------------------------------------------------------------------------------------
// GROUP 9 — R3/M3 (Ryan): the pending list is a snapshot, and the loop awaits inside it.
// ---------------------------------------------------------------------------------------------

test('W39 — R3/M3: a row cancelled DURING another row\'s dial is not dialled afterwards', async () => {
  // He reproduced it: `pendingAwaitingOurConfirm(listPending())` is read once, so every row after
  // the first is acted on against a list as old as all the confirms before it. Hold A's confirm,
  // cancel B while it hangs, release A — and we still sent our signed confirm to B, whose pending
  // row no longer existed. The operator had withdrawn and the machine kept asking for them.
  const m = mountRetry({ rows: [{ id: 'A', confirm: true }, { id: 'B', confirm: true }] });
  m.park(1);
  const run = m.run();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(m.dialled, ['10.0.0.1:53318'], 'A is in flight');
  // The operator presses Cancel on B while A hangs.
  m.state.cancelPending('B');
  await m.release();
  await run;
  assert.deepEqual(m.dialled, ['10.0.0.1:53318'], 'B is never dialled: it was withdrawn mid-loop');
  assert.deepEqual(m.finalized, ['A'], 'and A, which was still on file, completes as it should');
});

test('W40 — R3/M3: Ignore withdraws it too, and an untouched second row is still dialled', async () => {
  // Ignore is the other withdrawal gesture, and it must behave the same.
  const ignored = mountRetry({ rows: [{ id: 'A', confirm: true }, { id: 'B', confirm: true }] });
  ignored.park(1);
  const run = ignored.run();
  await new Promise((r) => setTimeout(r, 0));
  ignored.state.ignore('B');
  await ignored.release();
  await run;
  assert.deepEqual(ignored.dialled, ['10.0.0.1:53318']);
  // THE CONTROL, without which the guard could be "never dial the second row" and still pass:
  // with nobody cancelling anything, both rows are dialled.
  const both = mountRetry({ rows: [{ id: 'A', confirm: true }, { id: 'B', confirm: true }] });
  both.park(1);
  const run2 = both.run();
  await new Promise((r) => setTimeout(r, 0));
  await both.release();
  await run2;
  assert.deepEqual(both.dialled, ['10.0.0.1:53318', '10.0.0.2:53318'], 'an untouched row is still dialled');
});

test('W41 — R3/M3: the guard is IDENTITY, not presence — a REPLACED row is not dialled either', async () => {
  // `=== row`, not `!== undefined`. A new handshake from that team_id during the await builds a
  // fresh pending object and supersedes the ceremony we planned to dial for; disclosing against
  // the old one would be answering a question that has been asked again differently.
  const m = mountRetry({ rows: [{ id: 'A', confirm: true }, { id: 'B', confirm: true }] });
  m.park(1);
  const run = m.run();
  await new Promise((r) => setTimeout(r, 0));
  m.state.recordHandshake(handshakeOf('B'), '10.0.0.9', 53318);   // B re-handshakes: new row object
  await m.release();
  await run;
  assert.deepEqual(m.dialled, ['10.0.0.1:53318'],
    'the superseded row is not dialled, and neither is the new one on this pass');
  assert.ok(m.state.getPending('B'), 'the fresh row is on file for the next beat');
});
