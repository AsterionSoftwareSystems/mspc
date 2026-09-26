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
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { suggestActiveId, bareName, noSuchAgentBody } = loadTs('src/main/hiveRecipient.ts');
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
