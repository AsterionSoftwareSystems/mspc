// t-620a S1+S2 (Jim's t620-roster-availability.md): "accepts work" is its own signal.
// S1: the in-main availability book -> fleet.json `accepting` / `unavailableReason` -> a loud
//     NOT ACCEPTING roster line, and the roster no longer says `breaker healthy` on quiet rows.
// S2: a dispatch to an agent that is not accepting bounces to the sender in main (no turn
//     spent); informs, replies, broadcasts, god-addressed and harness senders still deliver;
//     a bounce is never bounced again; the original is archived as bounced-*.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const A = loadTs('src/main/availability.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { ClosingTimeController } = loadTs('src/main/closingTime.ts');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t620a-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home });
  return { home, hive };
}

// ── S1: the book and the fields ────────────────────────────────────────────

test('S1: each source yields accepting:false with its reason; nothing marked = accepting', () => {
  const book = new A.AvailabilityBook();
  assert.deepEqual(A.availabilityFields(A.resolveAvailability(book.marksFor('x'), false)), { accepting: true, unavailableReason: null });
  const row = (marks, hold = false) => A.availabilityFields(A.resolveAvailability(marks, hold));
  book.mark('c', 'closing-time', '', 1000);
  assert.deepEqual(row(book.marksFor('c')), { accepting: false, unavailableReason: 'closing time' });
  book.mark('b', 'breaker', 'constrained: repeated tool Bash x9', 1000);
  assert.deepEqual(row(book.marksFor('b')), { accepting: false, unavailableReason: 'circuit breaker — constrained: repeated tool Bash x9' });
  book.mark('$', 'budget', 'constrained: cost cap: floor total over $50', 1000);
  assert.equal(row(book.marksFor('$')).unavailableReason, 'budget cap — constrained: cost cap: floor total over $50');
  assert.deepEqual(row([], true), { accepting: false, unavailableReason: 'on hold' });
  book.markUnavailable('d', 'wind-down note', 1000);
  assert.equal(row(book.marksFor('d')).unavailableReason, 'directive — wind-down note');
});

test('S1: priority is hold > closing time > budget > breaker > directive; since is kept on re-mark', () => {
  const book = new A.AvailabilityBook();
  book.markUnavailable('a', 'x', 1);
  book.mark('a', 'breaker', 'loop', 2);
  assert.equal(A.resolveAvailability(book.marksFor('a'), false).source, 'breaker');
  book.mark('a', 'budget', 'cap', 3);
  assert.equal(A.resolveAvailability(book.marksFor('a'), false).source, 'budget');
  book.mark('a', 'closing-time', '', 4);
  assert.equal(A.resolveAvailability(book.marksFor('a'), false).source, 'closing-time');
  assert.equal(A.resolveAvailability(book.marksFor('a'), true).source, 'hold');
  book.mark('a', 'closing-time', '', 99);
  assert.equal(book.marksFor('a').find((m) => m.source === 'closing-time').since, 4, 're-marking keeps the start time');
  book.clearSource('closing-time');
  assert.equal(A.resolveAvailability(book.marksFor('a'), false).source, 'budget');
  book.clear('a');
  assert.equal(A.resolveAvailability(book.marksFor('a'), false), null);
});

test('S1: the breaker writer tells a budget trip from a loop, and only constrained/stopped block work', () => {
  assert.equal(A.breakerSource('cost cap: floor total over $50 (top spender $12.00)'), 'budget');
  assert.equal(A.breakerSource('token cap: floor total over 1,000,000 tokens (top spender 400,000)'), 'budget');
  assert.equal(A.breakerSource('repeated tool Bash x9'), 'breaker');
  assert.deepEqual(['healthy', 'steering', 'constrained', 'stopped'].map(A.breakerBlocksWork), [false, false, true, true]);
  // index.ts feeds the book from every breaker decision and spreads the fields into each row.
  const ix = read('src/main/index.ts');
  assert.match(ix, /\.\.\.availabilityFields\(resolveAvailability\(availability\.marksFor\(id\), !!a\.onHold\)\)/);
  assert.match(ix, /if \(breakerBlocksWork\(d\.state\.level\)\) \{/);
  assert.match(ix, /hive\.setAvailabilityProvider\(/);
});

test('S1: closing time marks every steered worker (not god) and clears on cancel', async (t) => {
  const { hive } = await floor(t);
  const book = new A.AvailabilityBook();
  const steered = [];
  // t-2023: the fake stands in for ControlRegistry, and closing time now ASKS it whether an
  // agent can answer at all (ackExcuse). A fake that omits `snapshot` is a fake that lies about
  // the interface, so it gains the real method's shape — reachable by default here.
  // t-2023: a QUEUE-BACKED fake, not no-ops. closingTime now revokes only its OWN steer notes
  // (peekSteers -> clearSteers -> re-steer the survivors), and a fake whose steer() forgets, and
  // whose peekSteers() does not exist, can show that neither working nor broken. It stands in for
  // ControlRegistry, so it behaves like one.
  const steerQ = new Map();
  const control = {
    steer: (id, text) => { steered.push(id); if (!steerQ.has(id)) steerQ.set(id, []); steerQ.get(id).push(text); },
    peekSteers: (id) => [...(steerQ.get(id) ?? [])],
    clearSteers: (id) => { steerQ.delete(id); },
    snapshot: () => ({ paused: false, halted: false, autoDeliveryPaused: false, autoDeliveryPause: null, gatedTools: [], pendingSteers: 0 })
  };
  const ct = new ClosingTimeController(hive, () => ['god-1', 'jim-1', 'pam-1'], () => null, () => {}, control, book);
  t.after(() => ct.cancel());
  assert.equal(ct.start().ok, true);
  assert.deepEqual(['god-1', 'jim-1', 'pam-1'].map((id) => A.resolveAvailability(book.marksFor(id), false)?.source ?? null),
    [null, 'closing-time', 'closing-time']);
  ct.cancel();
  assert.deepEqual(['jim-1', 'pam-1'].map((id) => book.marksFor(id).length), [0, 0]);
});

function fleet(hive, rows) {
  hive.writeFleetSnapshot({ ts: Date.now() - 2000, agents: rows });
}

test('S1: the roster says NOT ACCEPTING once, loudly, and no `breaker healthy` on quiet rows', async (t) => {
  const { hive } = await floor(t);
  fleet(hive, [
    { id: 'god-1', name: 'Michael', role: 'orchestrator', isGod: true, breaker: 'healthy', tokens: 1000, lastActiveSecAgo: 5, accepting: true, unavailableReason: null },
    { id: 'jim-1', name: 'Jim', role: 'agent', breaker: 'healthy', lastActiveSecAgo: 50, accepting: false, unavailableReason: 'closing time' },
    { id: 'pam-1', name: 'Pam', role: 'agent', breaker: 'constrained', lastActiveSecAgo: 50, accepting: false, unavailableReason: 'on hold', onHold: true }
  ]);
  const line = hive.rosterContext();
  assert.equal(line.split('NOT ACCEPTING (closing time)').length - 1, 1);
  assert.match(line, /jim-1 "Jim" \([^)]*NOT ACCEPTING \(closing time\)/);
  assert.doesNotMatch(line, /breaker healthy/);
  assert.match(line, /breaker constrained/, 'a real breaker level still shows');
  // Pam is the last row: cut it out so the tail's own "NOT ACCEPTING (…)" explanation can't match.
  const pam = line.match(/pam-1 "Pam" \((.*?)\)\. This is the CURRENT floor/)[1];
  assert.match(pam, /ON HOLD/);
  assert.doesNotMatch(pam, /NOT ACCEPTING/, 'a hold is not said twice');
  assert.match(line, /Do NOT dispatch to it: a request to it is bounced back to you undelivered/);
  fleet(hive, [{ id: 'jim-1', name: 'Jim', role: 'agent', breaker: 'healthy', accepting: true, unavailableReason: null }]);
  assert.doesNotMatch(hive.rosterContext(), /NOT ACCEPTING/, 'no marker and no explanation when everyone accepts');
});

// ── S2: the bounce ─────────────────────────────────────────────────────────

const SINCE = Date.UTC(2026, 8, 15, 18, 0, 0);
const away = (ids, src = 'closing-time') => (id) => (ids.includes(id) ? { source: src, reason: '', since: SINCE } : null);
const log = (hive, kind) => hive.logTail(500).filter((e) => e.kind === kind);

test('S2: a request to an agent that is not accepting bounces to the sender, with the reason', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider(away(['jim-1']));
  const sent = hive.send({ to: 'jim-1', act: 'request', subject: 'T9 — build the thing', body: 'go' }, 'god-1');
  assert.equal(hive.inbox('jim-1').length, 0, 'nothing reaches the unavailable agent');
  const [b] = hive.inbox('god-1');
  assert.match(b.subject, /^UNDELIVERED: Jim is not accepting work \(closing time\)$/);
  assert.equal(b.act, 'inform');
  assert.equal(b.in_reply_to, sent.id);
  assert.match(b.body, /T9 — build the thing/);
  assert.match(b.body, /since 2026-09-15T18:00:00\.000Z \(source: closing-time\)/);
  assert.match(b.body, /--- original body ---\ngo$/);
  const [bl] = log(hive, 'bounce');
  assert.deepEqual([bl.to, bl.from, bl.source], ['jim-1', 'god-1', 'closing-time']);
  const [m] = log(hive, 'message');
  assert.deepEqual(m.delivered, []);
  assert.deepEqual(m.bounced, ['jim-1']);
});

test('S2: informs, replies, broadcasts, god-addressed and harness senders still deliver', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider(away(['jim-1', 'god-1']));
  hive.send({ to: 'jim-1', act: 'inform', subject: 'fyi' }, 'god-1');
  hive.send({ to: 'jim-1', act: 'request', subject: 're: status', in_reply_to: 'x-1' }, 'god-1');
  hive.send({ to: 'broadcast', act: 'request', subject: 'all hands' }, 'god-1');
  hive.send({ to: 'jim-1', act: 'request', subject: 'Circuit breaker: constrain' }, 'breaker');
  hive.send({ to: 'god-1', act: 'request', subject: 'please decide' }, 'pam-1');
  assert.deepEqual(hive.inbox('jim-1').map((m) => m.subject).sort(), ['Circuit breaker: constrain', 'all hands', 'fyi', 're: status']);
  assert.deepEqual(hive.inbox('god-1').map((m) => m.subject), ['please decide'], 'god always takes mail, and nothing bounced');
  assert.equal(log(hive, 'bounce').length, 0);
});

test('S2: a bounce is never bounced again, even when the sender is itself not accepting', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider(away(['jim-1', 'pam-1']));
  hive.send({ to: 'jim-1', act: 'request', subject: 'help me' }, 'pam-1');
  const back = hive.inbox('pam-1');
  assert.equal(back.length, 1, 'the bounce (an inform) reached the unavailable sender');
  assert.match(back[0].subject, /^UNDELIVERED: Jim/);
  // A request that already carries the prefix (a forwarded bounce) is not bounced a second time.
  hive.send({ to: 'jim-1', act: 'request', subject: 'UNDELIVERED: Pam is not accepting work (closing time)' }, 'pam-1');
  assert.equal(hive.inbox('jim-1').length, 1);
  assert.equal(log(hive, 'bounce').length, 1);
});

test('S2: the router archives a fully bounced dispatch as bounced-*, a delivered one as before', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider(away(['jim-1']));
  const out = path.join(hive.root(), 'agents', 'god-1', 'outbox');
  fs.mkdirSync(path.join(out, '.sent'), { recursive: true });
  fs.writeFileSync(path.join(out, 'm1.json'), JSON.stringify({ to: 'jim-1', act: 'request', subject: 'go', body: 'b' }));
  fs.writeFileSync(path.join(out, 'm2.json'), JSON.stringify({ to: 'pam-1', act: 'request', subject: 'go', body: 'b' }));
  assert.equal(hive.routeOnce(), 2);
  assert.deepEqual(fs.readdirSync(path.join(out, '.sent')).sort(), ['bounced-m1.json', 'm2.json']);
  assert.equal(hive.inbox('pam-1').length, 1);
  assert.equal(hive.inbox('jim-1').length, 0);
});

test('S2: without a provider (tests, before wiring) nothing bounces', async (t) => {
  const { hive } = await floor(t);
  hive.send({ to: 'jim-1', act: 'request', subject: 'go' }, 'god-1');
  assert.equal(hive.inbox('jim-1').length, 1);
});

test('S2 (Kelly): closing time\'s own chase reaches a marked worker; ordinary work still bounces', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider(away(['jim-1']));
  const seen = [];
  hive.setRoutedObserver((m, targets) => seen.push([m.subject, targets]));
  hive.send({ to: 'jim-1', act: 'request', subject: 'CLOSING TIME: please send your CLOSING-TIME-ACK' }, 'god-1');
  hive.send({ to: 'jim-1', act: 'request', subject: 'reminder', body: 'the closing-time instruction again: save and ACK' }, 'god-1');
  hive.send({ to: 'jim-1', act: 'request', subject: 'T9 — build the thing' }, 'god-1');
  assert.deepEqual(hive.inbox('jim-1').map((m) => m.subject).sort(), ['CLOSING TIME: please send your CLOSING-TIME-ACK', 'reminder']);
  assert.deepEqual(hive.inbox('god-1').map((m) => m.subject), ['UNDELIVERED: Jim is not accepting work (closing time)'], 'the Phyllis case still bounces');
  assert.deepEqual(seen.find(([s]) => s === 'T9 — build the thing')[1], [], 'observers are not told a bounced target got it');
  // The exemption is god-only and closing-time-only.
  hive.send({ to: 'jim-1', act: 'request', subject: 'closing time: cover for me' }, 'pam-1');
  hive.setAvailabilityProvider(away(['jim-1'], 'breaker'));
  hive.send({ to: 'jim-1', act: 'request', subject: 'closing time is near, start T10' }, 'god-1');
  assert.equal(hive.inbox('jim-1').length, 2);
  assert.equal(log(hive, 'bounce').length, 3);
});

test('S2 (Kelly): the closing-time brief and chase tell god to nudge with an inform', () => {
  const src = read('src/main/closingTime.ts');
  assert.match(src, /Nudge stragglers once if needed, as an act "inform" that names closing time/);
  assert.match(src, /re-send the closing-time instruction to each, as an act "inform"/);
});
