'use strict';

/**
 * t-692: a message to an id that is not on the floor must tell the SENDER, and may name a
 * replacement only when there is exactly one ACTIVE candidate.
 *
 * The bounce path logged the drop and bounced to GOD, then set a variable called `senderNotified`
 * — while notifying only god. The name asserted the opposite of the behaviour, which is how the gap
 * survived being read: every rebound cost god a manual re-send (three measured in one day: kelly,
 * breaker, angela).
 *
 * Dwight's reframing is what the rule below protects: a bare name is not INCOMPLETE, it is
 * AMBIGUOUS. Archived agents keep their directories, so several ids answer to one bare name, and a
 * guess that lands on an archived agent loses the message SILENTLY — worse than the rebound.
 * The FLOOR fixture below mirrors what I measured on 2026-09-26 (22 directories, 20 registry
 * entries; `andy` on FIVE ids, `angela`/`jim`/`kevin`/`oscar` on two each, exactly one active in
 * every case). It is a fixture on purpose: a test that read the live registry would pass or fail
 * according to who happens to be on the floor today.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { suggestActiveId, bareName, noSuchAgentBody } = loadTs('src/main/hiveRecipient.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const hive = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive.ts'), 'utf8');

/** The measured shape of this floor: every ambiguous bare name has exactly one live id. */
const FLOOR = {
  'andy-mtqg7r3z': { archived: true },
  'andy-mtqg7uct': { archived: true },
  'andy-mtqg7veh': { archived: true },
  'andy-mtqggdry': { archived: true },
  'andy-mu30np03': {},
  'angela-mtqgika6': { archived: true },
  'angela-mtqh1lic': {},
  'jim-mthgsibm': { archived: true },
  'jim-mthgxasm': {},
  'kevin-mthlq4v8': { archived: true },
  'kevin-mtwyqtsq': {},
  'oscar-mthl9k2x': { archived: true },
  'oscar-mtwysxdo': {},
  'god': {},
  'stanley-mthkru0l': {}
};

test('1. a bare name resolves to the one ACTIVE id, across every ambiguous name on this floor', () => {
  assert.equal(suggestActiveId('andy', FLOOR), 'andy-mu30np03', 'five directories, one alive');
  assert.equal(suggestActiveId('angela', FLOOR), 'angela-mtqh1lic');
  assert.equal(suggestActiveId('jim', FLOOR), 'jim-mthgxasm');
  assert.equal(suggestActiveId('kevin', FLOOR), 'kevin-mtwyqtsq');
  assert.equal(suggestActiveId('oscar', FLOOR), 'oscar-mtwysxdo');
});

test('2. an ARCHIVED id is never the suggestion — that is the silent-loss trap', () => {
  // The whole point of Dwight's reframing: guessing a suffix can hit an agent that is off the
  // floor, and the message then vanishes into an inbox nobody reads.
  for (const [id, a] of Object.entries(FLOOR)) {
    if (!a.archived) continue;
    const s = suggestActiveId(id, FLOOR);
    assert.ok(s === undefined || FLOOR[s].archived !== true, `${id} must not be answered with an archived id (got ${s})`);
  }
  // And a guessed suffix that does not exist still lands on the live one, not on an archived sibling.
  assert.equal(suggestActiveId('andy-mu30np0X', FLOOR), 'andy-mu30np03');
  assert.equal(suggestActiveId('oscar-mthl9k2z', FLOOR), 'oscar-mtwysxdo');
});

test('3. TWO active agents with one bare name: no guess at all', () => {
  const twoAlive = { ...FLOOR, 'oscar-mu999999': {} };
  assert.equal(suggestActiveId('oscar', twoAlive), undefined,
    'ambiguous among the LIVE is exactly when a suggestion would be a coin flip');
  assert.equal(suggestActiveId('nobody', FLOOR), undefined, 'no candidate at all: no suggestion');
  assert.equal(suggestActiveId('', FLOOR), undefined);
  assert.equal(suggestActiveId('   ', FLOOR), undefined);
});

test('4. the failed token is never suggested back to the sender', () => {
  // This runs only after delivery to that exact token failed, so echoing it would be advice to
  // retry precisely what did not work.
  assert.equal(suggestActiveId('andy-mu30np03', FLOOR), undefined,
    'the only active andy IS the token: nothing left to suggest');
  assert.equal(bareName('andy-mu30np03'), 'andy');
  assert.equal(bareName('god'), 'god', 'an id with no dash is its own bare name');
  // t-692 R2 (Angela): the FIRST dash, not the last. Her M7 (indexOf -> lastIndexOf) survived my
  // whole set, because every id in the fixture has exactly one dash — so the fixture could not tell
  // the two partitions apart. It is a measured choice (this floor has no multi-dash id today), but a
  // choice nobody pinned is a choice the next edit is free to reverse.
  assert.equal(bareName('prep-assistant-1'), 'prep', 'the bare name stops at the FIRST dash');
  assert.equal(bareName('a-b-c-d'), 'a');
});

test('5. the body offers the suggestion as a QUESTION, and says plainly when it will not guess', () => {
  const withHint = noSuchAgentBody('oscar', 'oscar-mtwysxdo', 'please review t-1');
  assert.match(withHint, /NOT delivered/);
  assert.match(withHint, /no agent "oscar" on this floor/);
  assert.match(withHint, /Did you mean "oscar-mtwysxdo"\?/, 'a question: the router is guessing from a name');
  assert.match(withHint, /only ACTIVE agent/);
  assert.match(withHint, /please review t-1/, 'the original body travels with the bounce');

  const noHint = noSuchAgentBody('ghost', undefined, 'please review t-1');
  assert.match(noHint, /not guessing one/i);
  assert.equal(/Did you mean/.test(noHint), false, 'no candidate means no name is offered');
  assert.match(noHint, /live roster/);
});

test('6. wiring: the no-inbox branch notifies the SENDER, not only god', () => {
  // The defect was structural, not textual: the branch set `senderNotified` and told god alone.
  assert.match(hive, /kind: 'drop', reason: 'no-inbox'/, 'the branch under test is still this one');
  const at = hive.indexOf("reason: 'no-inbox'");
  const tail = hive.slice(at, at + 2600);
  assert.match(tail, /this\.notifySender\(/, 'the sender must be told on this path');
  assert.match(tail, /noSuchAgentBody\(t, suggestActiveId\(t, reg\.agents\), msg\.body\)/,
    'and told with the suggestion computed from the ACTIVE registry');
  assert.match(tail, /if \(msg\.from !== godId\)/, 'god already gets the bounce copy: no duplicate');
  // The suggestion must come from the registry, never from a directory listing — a directory
  // listing includes archived agents, which is the trap.
  assert.equal(/suggestActiveId\([^)]*readdir/.test(hive), false);
});

/**
 * R1 (Angela, blocking): the defect this card fixes is that the branch never told the SENDER, and
 * the only test guarding that was a regex over hive.ts. Her M6 measured it — deleting the whole
 * notifySender block left every executable test green and reddened the regex alone. So the fix that
 * IS the card was not executably pinned, while tests 1-5 (the decision) were.
 *
 * That also broke the floor precedent for this very family: t673 and t674 are 100% `new HiveManager`
 * over a tmpdir, and hive-unknown-recipient.test.cjs — the pre-existing test of THIS branch — already
 * has the harness. And the regex is fragile in both directions: its 2600-char window breaks when the
 * branch legitimately grows, and an early `return` between the guard and the call would leave it
 * green over dead behaviour.
 *
 * This runs the seam: a real registry in a tmpdir, a real send, a real inbox read. The suggestion is
 * therefore proved to come from the registry — which is exactly what a regex cannot show.
 */
test('7. WIRING, EXECUTED: the sender is told, with the right suggestion, and the archived sibling is never named', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t692-wire-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'oscar-mtwysxdo', name: 'Oscar', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'oscar-mthl9k2x', name: 'OscarOld', provider: 'claude', cwd: home });
  const regPath = path.join(hive.root(), 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.agents['oscar-mthl9k2x'].archived = true;   // the trap: a live sibling and a dead one
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));

  // A bare name, from a live agent: exactly the mistake that cost god three manual re-sends.
  hive.send({ to: 'oscar', act: 'request', subject: 'review t-1', body: 'please' }, 'oscar-mtwysxdo');

  const mine = hive.inbox('oscar-mtwysxdo');
  assert.equal(mine.length, 1, 'the SENDER is told — this is the defect, and it is now executed');
  assert.match(mine[0].subject, /\[undelivered — no agent "oscar" on this floor\]/);
  assert.match(mine[0].body, /Did you mean "oscar-mtwysxdo"\?/, 'and the suggestion comes from the REAL registry');
  assert.equal(/oscar-mthl9k2x/.test(mine[0].body), false, 'the archived sibling is never named');
  assert.match(mine[0].body, /please/, 'the original body travels with the bounce');
  assert.equal(hive.inbox('god-1').length, 1, 'god keeps his single copy: the t-620 contract holds');
});
