'use strict';

/**
 * t-530 W3 (t-523 audit §1): registry.json and fleet.json are written temp + rename,
 * the roster pattern (roster.ts write), at EVERY site.
 *
 * Before, half the registry sites and every fleet site wrote the file in place, so a
 * crash in the middle of the write left a truncated JSON on disk, and registry()
 * turns an unparseable registry into an empty floor without a word.
 *
 * The crash is simulated by making fs.writeFileSync write half of its bytes to the
 * target and throw, which is what a power cut does to an in-place write. With temp +
 * rename the half-written bytes land in the temp file, which is removed, and the real
 * file keeps its previous contents.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hive.ts'), 'utf8');

function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t530-w3-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(path.join(root, 'agents', 'jim-1'), { recursive: true });
  const reg = {
    godId: null,
    agents: { 'jim-1': { id: 'jim-1', name: 'Jim', role: 'reviewer', provider: 'claude', cwd: home, createdAt: 1, lastSeen: 1, status: 'idle' } }
  };
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify(reg, null, 2));
  fs.writeFileSync(path.join(root, 'fleet.json'), JSON.stringify({ ts: 1, agents: [{ id: 'jim-1', name: 'Jim' }] }, null, 2));
  return { root, hive: new HiveManager(() => home) };
}

/** Every write whose file name starts with `target` gets half its bytes, then throws. */
function crashMidWrite(t, target) {
  const real = fs.writeFileSync;
  fs.writeFileSync = function (p, data, ...rest) {
    if (path.basename(String(p)).startsWith(target)) {
      const body = String(data);
      real.call(fs, p, body.slice(0, Math.floor(body.length / 2)));
      throw new Error('simulated crash mid-write');
    }
    return real.call(fs, p, data, ...rest);
  };
  t.after(() => { fs.writeFileSync = real; });
}

const parse = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const tempLeftovers = (root) => fs.readdirSync(root).filter((f) => f.includes('.tmp'));

test('a crash while renaming leaves registry.json whole, with the old name', (t) => {
  const { root, hive } = floor(t);
  crashMidWrite(t, 'registry.json');
  assert.equal(hive.renameAgent('jim-1', 'James').ok, false);
  assert.equal(parse(path.join(root, 'registry.json')).agents['jim-1'].name, 'Jim');
  assert.deepEqual(tempLeftovers(root), [], 'a failed write must not leave its temp file behind');
});

test('a crash while changing the role leaves registry.json whole, with the old role', (t) => {
  const { root, hive } = floor(t);
  crashMidWrite(t, 'registry.json');
  assert.equal(hive.patchAgentRole('jim-1', 'producer').ok, false);
  assert.equal(parse(path.join(root, 'registry.json')).agents['jim-1'].role, 'reviewer');
  assert.deepEqual(tempLeftovers(root), []);
});

test('a crash on the fleet patch of a hold leaves fleet.json whole, and the registry keeps the hold', (t) => {
  const { root, hive } = floor(t);
  crashMidWrite(t, 'fleet.json');
  assert.deepEqual(hive.setAgentHold('jim-1', true), { ok: true, onHold: true });
  const fleet = parse(path.join(root, 'fleet.json'));
  assert.equal(fleet.agents[0].onHold, undefined, 'the fleet cache keeps its previous contents');
  assert.equal(parse(path.join(root, 'registry.json')).agents['jim-1'].onHold, true, 'the registry is the record');
  assert.deepEqual(tempLeftovers(root), []);
});

test('a crash in the periodic fleet snapshot leaves the previous snapshot readable and does not throw', (t) => {
  const { root, hive } = floor(t);
  crashMidWrite(t, 'fleet.json');
  assert.doesNotThrow(() => hive.writeFleetSnapshot({ ts: 2, agents: [] }));
  assert.equal(parse(path.join(root, 'fleet.json')).ts, 1);
  assert.deepEqual(tempLeftovers(root), []);
});

test('without a crash every write lands, and nothing is left beside the files', (t) => {
  const { root, hive } = floor(t);
  assert.equal(hive.renameAgent('jim-1', 'James').ok, true);
  assert.equal(hive.patchAgentRole('jim-1', 'producer').ok, true);
  assert.deepEqual(hive.setAgentHold('jim-1', true), { ok: true, onHold: true });
  const reg = parse(path.join(root, 'registry.json')).agents['jim-1'];
  assert.deepEqual([reg.name, reg.role, reg.onHold], ['James', 'producer', true]);
  const row = parse(path.join(root, 'fleet.json')).agents[0];
  assert.deepEqual([row.name, row.onHold], ['James', true]);
  hive.writeFleetSnapshot({ ts: 3, agents: [] });
  assert.equal(parse(path.join(root, 'fleet.json')).ts, 3);
  assert.deepEqual(tempLeftovers(root), []);
});

test('no site writes registry.json or fleet.json in place', () => {
  assert.doesNotMatch(SRC, /this\.writeJson\((join\(root, 'registry\.json'\)|fleetPath|registry,)/);
  assert.doesNotMatch(SRC, /writeFileSync\(join\(root, 'fleet\.json'\)/);
  // The whole method, signature to closing brace: a fixed character window broke
  // as soon as the helper grew a parameter (t-529b's mode option).
  const start = SRC.indexOf('private atomicWriteJson(');
  const helper = SRC.slice(start, SRC.indexOf('\n  }\n', start) + 4);
  assert.match(helper, /rmSync\(tmp/, 'the helper removes its temp file when a write fails');
});
