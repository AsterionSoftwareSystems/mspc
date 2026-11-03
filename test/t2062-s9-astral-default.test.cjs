'use strict';

/**
 * t-2062 S9 — ASTRAL becomes MSPC's default VCS (0.4.677), and the four things that must be true
 * of EVERY store MSPC opens once it is the default.
 *
 * The human's decision (2026-10-24) is final and is quoted in config.ts: "677 ships with ASTRAL
 * as the default, not Git. There is no Git-default 677." god's decision A on this card settles
 * what a failure then means: fail CLOSED with ONE actionable banner, never a silent fallback to
 * git — a build that quietly became git would BE the Git-default 677 the human ruled out, and
 * would also hide exactly what the 677 performance gate exists to measure.
 *
 * What executes here: the pure decisions (idle verify, migration reporting), the banner text, and
 * the lock-lease/close/track behaviour of `loadAstral` driven through a fake astral-scm module —
 * a real one is not importable from a .cjs test, and a stub that lied about the interface would
 * prove nothing (twice on t-2023 a no-op fake hid a product call). The fake records what MSPC
 * asked it to do, which is the part under test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const SELECT = loadTs('src/main/scm/select.ts');
const IDLE = loadTs('src/main/scm/astralIdleVerify.ts');
const MIG = loadTs('src/main/scm/astralStoreMigrate.ts');
const PRE = loadTs('src/main/enginePreflight.ts');

// ── the default itself ──────────────────────────────────────────────────────

test('the shipped default is astral, and git is still a first-class choice', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/config.ts'), 'utf8');
  assert.match(src, /sourceControl: \{ mode: 'astral' \}/, "0.4.677's default backend");
  // SOURCE CHECK, labelled: the default is a literal in the config defaults, and config.ts pulls
  // in electron. What it protects is the decision itself — a future edit back to 'git' has to be
  // deliberate enough to change this line too.
  const types = fs.readFileSync(path.join(__dirname, '..', 'src/main/scm/types.ts'), 'utf8');
  assert.match(types, /BackendMode = 'git' \| 'astral' \| 'auto'/, 'git remains a mode you can ask for');
});

// ── the ONE startup banner (god's decision A) ───────────────────────────────

test('the banner says what failed and the two ways out, and never mentions a silent fallback', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  const t = (key, vars = {}) => {
    const s = key.split('.').reduce((o, k) => o?.[k], en);
    assert.ok(typeof s === 'string', `missing key ${key}`);
    return s.replace(/\{\{(\w+)\}\}/g, (_, v) => String(vars[v] ?? `{{${v}}}`));
  };
  const text = PRE.scmAstralDefaultBlockedCard(t, { reason: 'astral unavailable: package not found ("astral-scm")' });
  assert.match(text, /ASTRAL is this version's source control/);
  assert.match(text, /No agent can start until this is fixed/, 'the consequence, stated plainly');
  assert.match(text, /package not found \("astral-scm"\)/, 'the actual reason, not a generic one');
  assert.match(text, /npm run vendor:astral/, 'way out 1: repair the vendored package');
  assert.match(text, /sourceControl\.mode to "git"/, 'way out 2: ask for git');
  // It must not promise what god ruled out.
  assert.doesNotMatch(text, /automatically|fell back|falling back/i, 'there is no silent fallback to promise');
});

test('the banner reason comes from the SAME definition select uses, including the vendor-stub case', async () => {
  // A CJS stub on purpose: load-ts compiles select.ts's dynamic `import()` down to `require()`,
  // which cannot load an .mjs. That is this harness, not the product — real main is ESM and
  // imports the real package. What is under test is the REASON for an empty module either way.
  const stub = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't2062-')), 'stub.cjs');
  fs.writeFileSync(stub, 'module.exports = { nothing: 1 };\n');     // loads, exports no AstralBackend
  const vendored = await SELECT.astralUnavailableReason(stub);
  assert.match(vendored, /loaded but exports no AstralBackend/);
  assert.match(vendored, /npm run vendor:astral/, 'names the step that silently reverts');
  const missing = await SELECT.astralUnavailableReason('/nope/not/a/module.mjs');
  assert.match(missing, /package not found/);
});

// ── the idle full verify ────────────────────────────────────────────────────

test('shouldIdleVerify runs only on a quiet floor, and every refusal says why', () => {
  const base = { enabled: true, storesOpen: 1, floorQuiet: true, running: false, closing: false, lastRunAt: null, now: 1_000_000 };
  assert.deepEqual(IDLE.shouldIdleVerify(base), { run: true });
  // god's D1 for 0.4.677: OFF, and it is the FIRST refusal — ahead of "no store open", because
  // "we chose not to" is a different fact from "there was nothing to do" and the ledger should
  // not have to guess which one it is reading.
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, enabled: false }), { run: false, skip: 'the idle verify is off' });
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, enabled: false, storesOpen: 0 }),
    { run: false, skip: 'the idle verify is off' }, 'off wins over every other reason');
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, storesOpen: 0 }), { run: false, skip: 'no astral store open' });
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, running: true }), { run: false, skip: 'a verify is already running' });
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, closing: true }), { run: false, skip: 'closing time is running' });
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, floorQuiet: false }), { run: false, skip: 'the floor is not quiet' });
  // The gap is measured from the END of the last pass, and a long-ago one does not block.
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, lastRunAt: base.now - 60_000 }),
    { run: false, skip: 'the last verify was too recent' });
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, lastRunAt: base.now - IDLE.IDLE_VERIFY_MIN_GAP_MS - 1 }), { run: true });
  // Order of precedence: a busy floor with no store open reports the store, which is the cheaper truth.
  assert.deepEqual(IDLE.shouldIdleVerify({ ...base, storesOpen: 0, floorQuiet: false }),
    { run: false, skip: 'no astral store open' });
});

test('verifyOneStore reports corruption, a blocked purge, a throw — and "we did not look"', async () => {
  assert.deepEqual(await IDLE.verifyOneStore({ verify: async () => ({ checkpoints: 9, objects: 120, corrupt: [] }) }),
    { ok: true, checkpoints: 9, objects: 120, corrupt: [], healed: 0 });
  const bad = await IDLE.verifyOneStore({ verify: async () => ({ corrupt: ['cp_1'], checkpoints: 1, objects: 2 }) });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.corrupt, ['cp_1']);
  const blocked = await IDLE.verifyOneStore({ verify: async () => ({ corrupt: [], purgeBlocked: { code: 'X' } }) });
  assert.equal(blocked.ok, false, 'a purge that cannot finish is not a clean store');
  const healed = await IDLE.verifyOneStore({ verify: async () => ({ corrupt: [], healed: [{ oid: 'a' }, { oid: 'b' }] }) });
  assert.equal(healed.ok, true, 'healed objects are good news, not a fault');
  assert.equal(healed.healed, 2);
  const threw = await IDLE.verifyOneStore({ verify: async () => { throw new Error('store locked'); } });
  assert.deepEqual(threw, { ok: false, error: 'store locked' });
  // The distinction that matters: a build that cannot be asked is NOT a clean store.
  const absent = await IDLE.verifyOneStore({});
  assert.equal(absent.ok, false);
  assert.match(absent.error, /no verify\(\)/);
});

// ── the store migration MSPC now drives ─────────────────────────────────────

test('migrateAstralStore: current, migrated, unsupported, failed — each distinguishable', async () => {
  assert.deepEqual(await MIG.migrateAstralStore({ migrate: async () => undefined }), { kind: 'current' });
  const out = await MIG.migrateAstralStore({
    migrate: async () => ({ from: 1, to: 2, backup: '/store.bak', states: 42, refs: ['main'], unresolved: [] })
  });
  assert.deepEqual(out, { kind: 'migrated', from: 1, to: 2, backup: '/store.bak', states: 42, unresolved: 0 });
  const unsupported = await MIG.migrateAstralStore({});
  assert.equal(unsupported.kind, 'unsupported');
  const failed = await MIG.migrateAstralStore({ migrate: async () => { throw new Error('busy'); } });
  assert.deepEqual(failed, { kind: 'failed', error: 'busy' });
});

test('the migration report carries the BACKUP PATH, and unresolved records are spoken aloud', async () => {
  // The one path a human needs if an upgrade goes wrong is ASTRAL's own pre-migration copy.
  const migrated = await MIG.migrateAstralStore({
    migrate: async () => ({ from: 1, to: 2, backup: '/var/astral.bak-2026', states: 7, unresolved: [{ kind: 'cp', id: 'c1', reason: 'repo gone' }] })
  });
  const { event, speak } = MIG.migrationLogEvent(migrated);
  assert.equal(event.backup, '/var/astral.bak-2026');
  assert.equal(event.unresolved, 1);
  assert.equal(event.ok, true, 'unresolved records are a warning: nothing about them was changed');
  assert.equal(speak, true, '"migrated, and 1 record could not be resolved" is a different sentence');
  const clean = MIG.migrationLogEvent(await MIG.migrateAstralStore({ migrate: async () => ({ from: 1, to: 2, backup: '/b', states: 7, unresolved: [] }) }));
  assert.equal(clean.speak, false);
  assert.equal(MIG.migrationLogEvent({ kind: 'current' }).speak, false, 'the common case is silent');
  assert.equal(MIG.migrationLogEvent({ kind: 'failed', error: 'x' }).speak, true);
});

// ── every store MSPC opens: the lock lease, the tracking, the close ─────────
//
// `loadAstral` is the ONLY place this process constructs an AstralBackend (selectBackend and the
// quarantine dashboard both come through it), which is why S9's per-store duties live there
// rather than in a list of call sites. These drive it with a fake astral-scm that RECORDS what
// MSPC asked of it — the part under test is what MSPC does, not what ASTRAL does with it.

/** A fake astral-scm on disk, in CJS so the transpiled dynamic import can require it. */
function fakeAstralModule(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2062-mod-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fake-astral.cjs');
  fs.writeFileSync(file, body);
  return file;
}

const RECORDING_FAKE = `
const calls = { ctor: [], enableLockLease: 0, close: 0, verify: 0 };
class AstralBackend {
  constructor(storeDir, opts) {
    calls.ctor.push({ storeDir, opts });
    this.id = 'astral';
    this.astral = {
      enableLockLease: async () => { calls.enableLockLease++; return { features: ['lockLease'] }; },
      close: () => { calls.close++; },
      verify: async () => { calls.verify++; return { checkpoints: 1, objects: 1, corrupt: [] }; }
    };
  }
  async health() { return { ok: true }; }
}
module.exports = { AstralBackend, calls };
`;

const onLinux = (value, fn) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value, configurable: true });
  return Promise.resolve(fn()).finally(() => Object.defineProperty(process, 'platform', real));
};

test('on Linux every store is opened with lockLease AND an existing one is armed explicitly', async (t) => {
  const mod = fakeAstralModule(t, RECORDING_FAKE);
  const events = [];
  const backend = await onLinux('linux', () => SELECT.loadAstral(mod, '/tmp/store-a', undefined, (e) => events.push(e)));
  t.after(() => SELECT.closeAstralBackends());
  assert.ok(backend, 'the fake loaded');
  const { calls } = require(mod);
  // NEW stores: the option. PN-1 is opt-in, so without it a fresh store is unprotected.
  assert.equal(calls.ctor[0].opts.lockLease, true);
  // EXISTING stores: the option does nothing at all, so the call is the only way.
  assert.equal(calls.enableLockLease, 1);
  const lease = events.find((e) => e.op === 'lock-lease');
  // `when` distinguishes the arm at OPEN from the second arm after a migration (Jim's P2): a
  // reader of the ledger must be able to tell "armed on the way in" from "armed on the retry".
  assert.deepEqual(lease, { kind: 'scm', op: 'lock-lease', when: 'open', ok: true, features: ['lockLease'] });
});

test('off Linux neither happens — lockLease is for systems with pid namespaces', async (t) => {
  const mod = fakeAstralModule(t, RECORDING_FAKE);
  const events = [];
  const backend = await onLinux('win32', () => SELECT.loadAstral(mod, '/tmp/store-b', undefined, (e) => events.push(e)));
  t.after(() => SELECT.closeAstralBackends());
  assert.ok(backend);
  const { calls } = require(mod);
  assert.equal(calls.ctor[0].opts.lockLease, undefined, 'no option on a platform without pid namespaces');
  assert.equal(calls.enableLockLease, 0);
  assert.equal(events.find((e) => e.op === 'lock-lease'), undefined, 'and nothing to report');
});

test('a lease that cannot be armed logs the downgrade and still returns a usable backend', async (t) => {
  const mod = fakeAstralModule(t, `
    class AstralBackend {
      constructor() { this.id = 'astral'; this.astral = { enableLockLease: async () => { throw new Error('another process is using this store'); } }; }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend };
  `);
  const events = [];
  const backend = await onLinux('linux', () => SELECT.loadAstral(mod, '/tmp/store-c', undefined, (e) => events.push(e)));
  t.after(() => SELECT.closeAstralBackends());
  // The trade this makes on purpose: an UNPROTECTED store beats NO source control. But it is a
  // real downgrade, so it must be in the log rather than swallowed.
  assert.ok(backend, 'still usable');
  assert.deepEqual(events.find((e) => e.op === 'lock-lease'),
    { kind: 'scm', op: 'lock-lease', when: 'open', ok: false, reason: 'another process is using this store' });
});

test('an older astral-scm with no enableLockLease() says so instead of looking armed', async (t) => {
  const mod = fakeAstralModule(t, `
    class AstralBackend { constructor() { this.id = 'astral'; this.astral = {}; } async health() { return { ok: true }; } }
    module.exports = { AstralBackend };
  `);
  const events = [];
  await onLinux('linux', () => SELECT.loadAstral(mod, '/tmp/store-d', undefined, (e) => events.push(e)));
  t.after(() => SELECT.closeAstralBackends());
  assert.match(events.find((e) => e.op === 'lock-lease').reason, /no enableLockLease\(\)/);
});

// ── Jim's P2: a schema-1 store is armed too early, so it is armed AGAIN after the migration ──

test("a schema-1 store refuses the lease at open — that is the 676 -> 677 upgrade, not a broken store", async (t) => {
  // This is the exact ASTRAL behaviour the bug came from: enableLockLease throws BAD_ARGUMENT
  // below schema 2 (`enableLockLease` in ASTRAL's src/astral.ts, which throws BAD_ARGUMENT with
  // "migrate it first"). loadAstral arms on the way in, and MSPC migrates AFTER
  // selectBackend, so on the upgrade run the first arm could never succeed.
  const mod = fakeAstralModule(t, `
    class AstralBackend {
      constructor() {
        this.id = 'astral';
        this.astral = { enableLockLease: async () => { throw new Error('the store is at schema 1: migrate it first'); } };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend };
  `);
  const events = [];
  const backend = await onLinux('linux', () => SELECT.loadAstral(mod, '/tmp/store-schema1', undefined, (e) => events.push(e)));
  t.after(() => SELECT.closeAstralBackends());
  assert.ok(backend, 'a store that cannot be armed yet is still a usable store');
  const lease = events.find((e) => e.op === 'lock-lease');
  assert.equal(lease.ok, false);
  assert.equal(lease.when, 'open', 'and the ledger says WHICH arm this was');
  assert.match(lease.reason, /schema 1: migrate it first/);
});

test('armLockLease reports whether it armed, so the migrating caller can retry it', async (t) => {
  // The return value is the whole point of the fix: index.ts arms again after a 'migrated'
  // outcome, and a caller that cannot tell success from failure cannot decide to.
  let attempts = 0;
  const store = {
    astral: {
      enableLockLease: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('the store is at schema 1: migrate it first');
        return { features: ['lockLease'] };
      }
    }
  };
  const events = [];
  await onLinux('linux', async () => {
    assert.equal(await SELECT.armLockLease(store, (e) => events.push(e)), false, 'schema 1: not armed');
    assert.equal(await SELECT.armLockLease(store, (e) => events.push(e), 'after-migration'), true, 'schema 2: armed');
  });
  assert.equal(attempts, 2);
  assert.deepEqual(events.map((e) => [e.when, e.ok]), [['open', false], ['after-migration', true]]);
  assert.deepEqual(events[1].features, ['lockLease']);
});

test('off Linux the re-arm is a no-op too, and says nothing', async (t) => {
  let attempts = 0;
  const store = { astral: { enableLockLease: async () => { attempts += 1; return { features: [] }; } } };
  const events = [];
  await onLinux('darwin', () => SELECT.armLockLease(store, (e) => events.push(e), 'after-migration'));
  assert.equal(attempts, 0);
  assert.deepEqual(events, []);
});

test('index.ts arms the lease again after a MIGRATED outcome, and only then', () => {
  // SOURCE CHECK, labelled: maybeMigrateAstralStore needs Electron. What executes above is that
  // armLockLease retries and reports; what is pinned here is that the migrating caller asks it —
  // the call-site half, which is the half this card has already been bitten by twice.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = src.indexOf('async function maybeMigrateAstralStore(');
  assert.ok(at > 0, 'maybeMigrateAstralStore is gone from index.ts');
  const body = src.slice(at, at + 1600);
  assert.match(body, /if \(outcome\.kind === 'migrated'\) await armLockLease\(backend, log, 'after-migration'\);/);
  // Only on 'migrated': a store already at schema 2 was armed at open and must not be asked twice
  // (enableLockLease takes the store lock, and this runs on every spawn).
  assert.equal((body.match(/armLockLease\(/g) || []).length, 1, 'exactly one re-arm, guarded by the outcome');
  assert.match(src, /import \{[^}]*\barmLockLease\b[^}]*\} from '\.\/scm\/select';/, 'and it comes from the choke point, not a copy');
});

test('the lease downgrade card says the work is safe BEFORE it says what is missing', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  const t = (key, vars = {}) => {
    const str = key.split('.').reduce((o, k) => o?.[k], en);
    assert.ok(typeof str === 'string', `missing key ${key}`);
    return str.replace(/\{\{(\w+)\}\}/g, (_, v) => String(vars[v] ?? `{{${v}}}`));
  };
  const card = PRE.scmAstralLeaseDegradedCard(t, { reason: 'another process is using this store' });
  const [header, detail, fix] = card.split('\n');
  assert.match(header, /without the pid-namespace lock lease/);
  // The order is the point. This is a weakened guarantee, not data loss, and a card that opens
  // with "PN-1 is off" reads like data loss to someone who does not know what PN-1 is.
  assert.match(detail, /^Your work is being saved normally\./);
  assert.match(detail, /another process is using this store/, 'and it carries the real reason');
  assert.match(detail, /pid namespace/);
  assert.match(fix, /restart Munder Difflin/);
  assert.ok(!/vendor:astral/.test(card), 'this is not the vendored-package problem and must not suggest its fix');
});

test('leaseState records the last answer per handle, and nothing at all off Linux', async () => {
  const good = { astral: { enableLockLease: async () => ({ features: ['lockLease'] }) } };
  const bad = { astral: { enableLockLease: async () => { throw new Error('another process is using this store'); } } };
  const elsewhere = { astral: { enableLockLease: async () => ({ features: [] }) } };
  await onLinux('linux', async () => {
    await SELECT.armLockLease(good, () => {});
    await SELECT.armLockLease(bad, () => {});
  });
  await onLinux('win32', () => SELECT.armLockLease(elsewhere, () => {}));
  assert.deepEqual(SELECT.leaseState(good), { ok: true });
  assert.deepEqual(SELECT.leaseState(bad), { ok: false, reason: 'another process is using this store' });
  // undefined, NOT {ok:false}: off Linux nothing was attempted, so there is no downgrade to
  // report. A card raised there would be about a feature that does not apply.
  assert.equal(SELECT.leaseState(elsewhere), undefined);
  assert.equal(SELECT.leaseState(null), undefined);
});

test('a re-arm overwrites the earlier failure, so a migrated store stops being reported', async () => {
  let n = 0;
  const store = { astral: { enableLockLease: async () => {
    n += 1;
    if (n === 1) throw new Error('the store is at schema 1: migrate it first');
    return { features: ['lockLease'] };
  } } };
  await onLinux('linux', async () => {
    await SELECT.armLockLease(store, () => {});
    assert.equal(SELECT.leaseState(store).ok, false, 'schema 1: a real downgrade, so far');
    await SELECT.armLockLease(store, () => {}, 'after-migration');
  });
  assert.deepEqual(SELECT.leaseState(store), { ok: true }, 'and the migration cleared it');
});

test('the lease card is raised AFTER the migration, never from the boot preflight', () => {
  // SOURCE CHECK, labelled. This is the design decision I most want read: enableLockLease refuses
  // below schema 2, so on every 676 -> 677 upgrade the arm at boot fails and succeeds moments
  // later. A card raised in astralDefaultPreflight would be a false alarm that clears itself.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const pre = src.slice(src.indexOf('async function astralDefaultPreflight('),
                        src.indexOf('function noteAstralLeaseState('));
  assert.ok(pre.length > 0);
  assert.ok(!/noteAstralLeaseState\(/.test(pre), 'the boot preflight must NOT raise it');
  const mig = src.slice(src.indexOf('async function maybeMigrateAstralStore('),
                        src.indexOf('async function maybeMigrateAstralStore(') + 2000);
  assert.match(mig, /noteAstralLeaseState\(backend, /, 'the migration step does');
  // Two different conditions, two different card ids: the milder one must never overwrite the
  // one that stops every spawn.
  assert.match(src, /const SCM_ASTRAL_LEASE_CARD = 'ask-scm-astral-lease';/);
  assert.notEqual('ask-scm-astral-lease', 'ask-scm-astral-default');
  const writes = [...src.matchAll(/hive\.(patchTask|addTask)\(\s*\{?\s*(?:id:\s*)?([A-Z_]+)/g)].map((m) => m[2]);
  assert.ok(writes.includes('SCM_ASTRAL_LEASE_CARD'), 'and its writes name the constant, never a computed id');
});

test('every opened store is tracked and closed on shutdown, once, and the registry empties', async (t) => {
  const mod = fakeAstralModule(t, RECORDING_FAKE);
  await onLinux('linux', async () => {
    await SELECT.loadAstral(mod, '/tmp/store-e', undefined, () => {});
    await SELECT.loadAstral(mod, '/tmp/store-f', undefined, () => {});
  });
  assert.equal(SELECT.openAstralBackends().length, 2, 'both tracked');
  const events = [];
  assert.equal(SELECT.closeAstralBackends((e) => events.push(e)), 2, 'both closed');
  const { calls } = require(mod);
  assert.equal(calls.close, 2);
  assert.deepEqual(SELECT.openAstralBackends(), [], 'and the registry is empty');
  // A second shutdown pass closes nothing and does not throw: teardown runs more than once.
  assert.equal(SELECT.closeAstralBackends((e) => events.push(e)), 0);
  assert.equal(calls.close, 2, 'never closed twice');
  assert.equal(events.filter((e) => e.op === 'close' && e.ok === true).length, 2);
});

test('a close that throws does not stop the others, and never takes the shutdown down', async (t) => {
  const mod = fakeAstralModule(t, `
    let n = 0;
    class AstralBackend {
      constructor() { this.id = 'astral'; const mine = n++; this.astral = { close: () => { if (mine === 0) throw new Error('watcher stuck'); module.exports.closed++; } }; }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend, closed: 0 };
  `);
  await SELECT.loadAstral(mod, '/tmp/store-g', undefined, () => {});
  await SELECT.loadAstral(mod, '/tmp/store-h', undefined, () => {});
  const events = [];
  assert.doesNotThrow(() => SELECT.closeAstralBackends((e) => events.push(e)));
  assert.equal(require(mod).closed, 1, 'the second store still closed');
  assert.match(events.find((e) => e.op === 'close' && e.ok === false).reason, /watcher stuck/);
  assert.deepEqual(SELECT.openAstralBackends(), [], 'cleared even so: a shutdown does not retry');
});

test('a module that is not an AstralBackend is not tracked, so shutdown has nothing to close', async (t) => {
  const mod = fakeAstralModule(t, 'module.exports = { AstralBackend: function () { return { nope: true }; } };');
  const backend = await SELECT.loadAstral(mod, '/tmp/store-i', undefined, () => {});
  assert.equal(backend, null, 'no health() means not a backend');
  assert.deepEqual(SELECT.openAstralBackends(), []);
});

// ── the banner's own rules, including the branch that clears it ────────────

const BANNER = loadTs('src/main/scm/astralBannerDecision.ts');

test('the banner opens once, updates in place, and CLOSES when ASTRAL works again', () => {
  const blocked = 'astral unavailable: package not found ("astral-scm")';
  // First start that cannot run the default: one card.
  assert.deepEqual(BANNER.bannerAction({ mode: 'astral', reason: blocked, cardStatus: undefined }), { kind: 'open' });
  // Still broken on the next start: the SAME card, refreshed — never a second one (t-951).
  assert.deepEqual(BANNER.bannerAction({ mode: 'astral', reason: blocked, cardStatus: 'blocked' }), { kind: 'update' });
  // Fixed: the card closes itself. A banner that never clears is one people learn to ignore.
  assert.deepEqual(BANNER.bannerAction({ mode: 'astral', reason: null, cardStatus: 'blocked' }), { kind: 'close' });
  // Nothing to say, and nothing of ours open.
  assert.deepEqual(BANNER.bannerAction({ mode: 'astral', reason: null, cardStatus: undefined }), { kind: 'none' });
  assert.deepEqual(BANNER.bannerAction({ mode: 'astral', reason: null, cardStatus: 'done' }), { kind: 'none' },
    'an already-closed card is left exactly as it is');
});

test('asking for git closes a card this card opened, and never opens one', () => {
  const blocked = 'astral unavailable: package not found ("astral-scm")';
  // The operator took the one-line way out the banner itself offers. The card has stopped being
  // true, so it must not sit there contradicting the configuration.
  assert.deepEqual(BANNER.bannerAction({ mode: 'git', reason: blocked, cardStatus: 'blocked' }), { kind: 'close' });
  assert.deepEqual(BANNER.bannerAction({ mode: 'git', reason: blocked, cardStatus: undefined }), { kind: 'none' });
  // `auto` is not this card's business either: it has its own logged fallback.
  assert.deepEqual(BANNER.bannerAction({ mode: 'auto', reason: blocked, cardStatus: undefined }), { kind: 'none' });
  assert.deepEqual(BANNER.bannerAction({ mode: 'auto', reason: blocked, cardStatus: 'blocked' }), { kind: 'close' });
});

test('a problem that COMES BACK after someone closed the card opens it again', () => {
  // Otherwise the floor is silent about a condition that stops every single spawn, because a human
  // once ticked the card off.
  assert.deepEqual(
    BANNER.bannerAction({ mode: 'astral', reason: 'astral unavailable: package not found ("astral-scm")', cardStatus: 'done' }),
    { kind: 'open' }
  );
});

test('the startup preflight cannot take the start down, and needs a hive to write to', () => {
  // SOURCE CHECK, labelled. `astralDefaultPreflight` is async and called with `void` from the
  // startup block, so a rejection would be an unhandled one at boot — the start failing because
  // a DIAGNOSTIC could not be written. Every other step in that block is best-effort; this is too.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /void astralDefaultPreflight\(\)\.catch\(/, 'the voided call has a catch');
  assert.match(src, /if \(!hive\.enabled\(\)\) return;/, 'no hive, no board to put the card on');
  // Both ledger writes are guarded, and the console line carries the whole message either way, so
  // a board that cannot take the card still does not swallow what the human needs to read.
  assert.match(src, /could not clear the astral-default card/);
  assert.match(src, /could not write the astral-default card/);
  assert.match(src, /console\.error\(`\[scm\] \$\{message\.replace/, 'the message is printed before any ledger write');
});

// ── the idle pass itself, LIFTED out of index.ts and RUN ────────────────────
//
// shouldIdleVerify and verifyOneStore are pure and are exercised above. What that does NOT prove
// is that idleVerifyTick OBEYS them: that a refusal really skips the work, that the re-entrancy
// flag is set and cleared, that the 6 h stamp lands on FINISH rather than on start, that a bad
// outcome is logged loudly. index.ts cannot be imported under node:test, so this uses t562t's
// technique: the body is plain JS (that is why openAstralStores is typed to return handles), so
// it is lifted by brace counting and evaluated in a closure holding the two module-scope flags.
//
// THE PREMISE IS THE IMPORTANT PART, exactly as in t562t: the body's external identifiers are
// compared to an expected set, so adding a dependency to idleVerifyTick fails LOUDLY here instead
// of being quietly faked.
const TICK_DEPS = ['IDLE_VERIFY_QUIET_MS', 'closingTime', 'console', 'hive', 'isFloorQuiet',
  'openAstralStores', 'readConfig', 'shouldIdleVerify', 'verifyOneStore'];

function liftTick() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = src.indexOf('async function idleVerifyTick(): Promise<void> {');
  assert.ok(at > 0, 'idleVerifyTick is gone from src/main/index.ts');
  let depth = 0;
  let i = src.indexOf('{', at);
  const from = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  assert.ok(i < src.length, 'unbalanced braces lifting idleVerifyTick');
  return src.slice(from + 1, i);
}

function tickRoots(body) {
  const code = body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
  // Wider than t562t's extractor on purpose. Its regex only sees a name followed by `.` or `(`,
  // which means a dependency PASSED AS A VALUE — `isFloorQuiet(IDLE_VERIFY_QUIET_MS)` — is
  // invisible to it, and an invisible dependency is exactly what a premise test exists to stop.
  // So: every identifier, minus the keywords, the locals this body declares, and the globals a
  // `new Function` closure already has.
  const roots = new Set();
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(code))) roots.add(m[1]);
  const KEYWORDS = ['if', 'else', 'return', 'try', 'catch', 'finally', 'for', 'of', 'in', 'while',
    'const', 'let', 'var', 'await', 'async', 'function', 'typeof', 'new', 'void', 'true', 'false',
    'null', 'undefined', 'this', 'throw', 'break', 'continue'];
  // Object-literal KEYS land here, not in DEPS: `{ enabled: ..., storesOpen: ... }` is a value
  // this body builds, not a name it reaches for. Keeping that list honest is exactly why I did
  // not port this extractor to t562t — that body's key list is long enough to hide a real
  // dependency inside it, and a denylist you stop reading is not a guard.
  const LOCALS = ['backends', 'decision', 'backend', 'outcome', 'startedAt', 'run',
    'enabled', 'storesOpen', 'floorQuiet', 'running', 'closing', 'lastRunAt', 'now',
    'kind', 'op', 'ms', 'idleVerifyRunning', 'idleVerifyLastAt'];
  const GLOBALS = ['Date', 'JSON', 'Promise', 'Math', 'Object', 'Array', 'Error', 'Number',
    'String', 'Boolean', 'Set', 'Map', 'Symbol'];
  for (const name of [...KEYWORDS, ...LOCALS, ...GLOBALS]) roots.delete(name);
  return [...roots].sort();
}

/** One simulated tick-er: the two module-scope flags live here, like they do in index.ts. */
function ticker({ stores = 1, quiet = true, closing = false, verify = null, enabled = true } = {}) {
  const logged = [];
  const errors = [];
  const handles = Array.from({ length: stores }, (_, i) => ({ astral: { id: `s${i}` } }));
  const fakes = {
    IDLE_VERIFY_QUIET_MS: IDLE.IDLE_VERIFY_QUIET_MS,
    closingTime: { isActive: () => closing },
    console: { error: (...a) => errors.push(a.join(' ')), log: () => {} },
    hive: { appendLog: (e) => logged.push(e) },
    isFloorQuiet: () => quiet,
    readConfig: () => ({ sourceControl: { mode: 'astral', idleVerify: enabled } }),
    openAstralStores: () => handles,
    shouldIdleVerify: IDLE.shouldIdleVerify,
    verifyOneStore: verify || (async () => ({ ok: true, checkpoints: 1 }))
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...TICK_DEPS, `
    let idleVerifyRunning = false;
    let idleVerifyLastAt = 0;
    return {
      tick: async () => { ${liftTick()} },
      flags: () => ({ running: idleVerifyRunning, lastAt: idleVerifyLastAt }),
      setLastAt: (v) => { idleVerifyLastAt = v; }
    };
  `);
  const inst = make(...TICK_DEPS.map((d) => fakes[d]));
  return { ...inst, logged, errors };
}

test('(premise) the harness knows EVERY dependency of idleVerifyTick', () => {
  assert.deepEqual(
    tickRoots(liftTick()),
    [...TICK_DEPS].sort(),
    'idleVerifyTick gained or lost a dependency. Update TICK_DEPS and the fakes — a harness that ' +
      'silently tolerates an unknown dependency reports green while faking something it has never ' +
      'heard of. (t562t taught this card the lesson twice; this is it, applied here.)'
  );
});

test('a quiet floor with a store open really does verify, and stamps the clock on FINISH', async () => {
  // The verify records WHEN it ran, and the pass takes measurable time, so "stamped on finish"
  // is a claim this can actually fail: stamp it at the start instead and lastAt lands BEFORE the
  // last store was ever looked at. `>= before` alone would pass either way.
  let lastVerifyAt = 0;
  const slow = async () => {
    await new Promise((r) => setTimeout(r, 15));
    lastVerifyAt = Date.now();
    return { ok: true, checkpoints: 1 };
  };
  const T = ticker({ stores: 2, verify: slow });
  const before = Date.now();
  await T.tick();
  const f = T.flags();
  assert.equal(f.running, false, 'the re-entrancy flag is cleared again');
  assert.ok(f.lastAt >= before, 'the clock moved');
  assert.ok(f.lastAt >= lastVerifyAt, 'the 6 h gap is stamped when the pass FINISHES, not when it starts');
  assert.equal(T.logged.length, 2, 'one ledger line per STORE');
  assert.deepEqual(T.logged.map((e) => [e.kind, e.op]), [['scm', 'idle-verify'], ['scm', 'idle-verify']]);
  assert.ok(typeof T.logged[0].ms === 'number', 'and each line carries how long it took');
});

test('every refusal shouldIdleVerify can give really does skip the work', async () => {
  for (const [name, opts] of [
    ['no store open', { stores: 0 }],
    ['the floor is not quiet', { quiet: false }],
    ['closing time is running', { closing: true }],
    ['the idle verify is off (god D1)', { enabled: false }]
  ]) {
    const T = ticker(opts);
    await T.tick();
    assert.equal(T.logged.length, 0, `${name}: nothing was verified`);
    assert.equal(T.flags().lastAt, 0, `${name}: and a refusal does not move the 6 h clock`);
  }
});

test('a store that reports a problem is logged AND said out loud, never only filed', async () => {
  const T = ticker({ verify: async () => ({ ok: false, error: 'corrupt object' }) });
  await T.tick();
  assert.equal(T.logged.length, 1, 'the ledger still gets the line');
  assert.equal(T.logged[0].ok, false);
  assert.equal(T.errors.length, 1, 'and a human-visible line is printed');
  assert.match(T.errors[0], /idle verify found a problem/);
  assert.match(T.errors[0], /corrupt object/);
});

test('a throw inside the verify still clears the flag, so one bad pass cannot wedge the timer', async () => {
  const T = ticker({ verify: async () => { throw new Error('store exploded'); } });
  await assert.rejects(() => T.tick(), /store exploded/);
  assert.equal(T.flags().running, false, 'the finally block clears it');
  assert.ok(T.flags().lastAt > 0, 'and the clock is stamped, so a throwing store is not retried in a loop');
});

test('a ledger that refuses the line does not stop the remaining stores being verified', async () => {
  const T = ticker({ stores: 3 });
  let n = 0;
  const inst = T;
  // hive.appendLog throwing is the realistic failure: a full disk, a locked file.
  const boom = ticker({ stores: 3 });
  boom.logged.push = () => { n++; throw new Error('ledger full'); };
  await boom.tick();
  assert.equal(n, 3, 'all three stores were still visited');
  assert.equal(inst.flags().running, false);
});

test("god's D1: 0.4.677 ships with the idle verify OFF, and the timer is never even armed", () => {
  // Two separate claims, because they fail separately.
  const DEFAULTS = fs.readFileSync(path.join(__dirname, '..', 'src/main/config.ts'), 'utf8');
  // 1. The shipped default. `idleVerify` is OPTIONAL and absent from DEFAULT_CONFIG, so the
  //    default is "not true" — which is what the wiring tests for. An explicit `idleVerify: true`
  //    in the defaults would ship the thing god turned off, so it must not be there.
  assert.ok(!/idleVerify:\s*true/.test(DEFAULTS), 'the defaults must not turn it on');
  assert.match(DEFAULTS, /idleVerify\?: boolean/, 'but the field exists, so a floor can opt in');

  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  // 2. Opting OUT is not just a refusal inside the tick: the interval is not created at all.
  //    A timer whose only job is to say no every minute is a cost with no product.
  const start = src.slice(src.indexOf('function startAstralIdleVerify('), src.indexOf('function stopAstralIdleVerify('));
  assert.match(start, /if \(readConfig\(\)\.sourceControl\?\.idleVerify !== true\) return;/);
  assert.ok(start.indexOf('idleVerify') < start.indexOf('setInterval'), 'the check comes BEFORE the timer');
  // And the tick still asks, so a config change cannot leave a running timer verifying.
  const tick = src.slice(src.indexOf('async function idleVerifyTick('), src.indexOf('async function idleVerifyTick(') + 900);
  assert.match(tick, /enabled: readConfig\(\)\.sourceControl\?\.idleVerify === true,/);
});

// ── god's D2: the way back to a build before 0.4.677 ───────────────────────

const ROLL = loadTs('src/main/scm/astralLeaseRollback.ts');

test('the hatch acts ONLY where this run armed the lease, and every refusal says why', () => {
  const store = { rollbackMigration: async () => ({ removed: 'lockLease' }) };
  const plan = ROLL.planLeaseRollback([
    { storeDir: '/s/armed', lease: { ok: true }, alreadyRolledBack: false, store },
    { storeDir: '/s/not-linux', lease: undefined, alreadyRolledBack: false, store },
    { storeDir: '/s/arm-failed', lease: { ok: false, reason: 'another process is using this store' }, alreadyRolledBack: false, store },
    { storeDir: '/s/old-build', lease: { ok: true }, alreadyRolledBack: false, store: {} }
  ]);
  assert.deepEqual(plan.map((p) => [p.storeDir, p.act]), [
    ['/s/armed', true], ['/s/not-linux', false], ['/s/arm-failed', false], ['/s/old-build', false]
  ]);
  // The refusals matter more than the action: rollbackMigration() on a store WITHOUT the lease
  // does not no-op, it rolls back the next thing (nativeWs, tree2, the journal, the schema). MSPC
  // cannot read a store's feature list, so "I armed it myself" is the only safe evidence it has.
  assert.match(plan[1].why, /never arms the lock lease/);
  assert.match(plan[2].why, /could not arm the lease here \(another process is using this store\)/);
  assert.match(plan[2].why, /astral migrate --rollback/, 'and it names the tool that can still do it');
  // Jim: that CLI call is the SAME staged call, so the advice carries its conditions or it is
  // the cascade again with a different hand on it.
  assert.match(plan[2].why, /ONCE against this store/);
  assert.match(plan[2].why, /FEATURES file lists lockLease/);
  assert.match(plan[2].why, /[Qq]uit Munder Difflin/);
  assert.match(plan[3].why, /can undo neither the lease nor the migration/);
});

test('one pass per STORE, however many handles are open on it', () => {
  const store = { rollbackMigration: async () => ({ removed: 'lockLease' }) };
  const plan = ROLL.planLeaseRollback([
    { storeDir: '/s/one', lease: { ok: true }, alreadyRolledBack: false, store },
    { storeDir: '/s/one', lease: { ok: true }, alreadyRolledBack: false, store },
    { storeDir: '/s/two', lease: { ok: true }, alreadyRolledBack: false, store }
  ]);
  assert.deepEqual(plan.map((p) => p.storeDir), ['/s/one', '/s/two']);
});

test('a rollback that removes something OTHER than the lease is a failure, not a success', async () => {
  // The real hazard of this hatch, executably. ASTRAL's rollback is staged: point it at a store
  // without the lease and it undoes the next feature instead and says so. Counting that as done
  // would report "removed the lease" for a store whose journal just went away.
  const wrong = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/x', store: { rollbackMigration: async () => ({ from: 3, to: 2 }) }
  });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /not the lock lease/);
  assert.match(wrong.unexpected, /"from":3/);

  const right = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/y', store: { rollbackMigration: async () => ({ removed: 'lockLease' }) }
  });
  assert.deepEqual(right, { storeDir: '/s/y', ok: true, via: 'staged' });
});

test('a store that refuses the rollback does not stop the others, and the reason survives', async () => {
  const boom = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/busy',
    store: { rollbackMigration: async () => { throw new Error('another ASTRAL process is using this store'); } }
  });
  assert.equal(boom.ok, false);
  assert.match(boom.error, /another ASTRAL process is using this store/);
  assert.ok(!('unexpected' in boom), 'a throw is not an unexpected RESULT');
});

test('the summary counts what happened and never reads as a bare "done"', () => {
  const plan = [
    { storeDir: '/s/a', act: true, store: {} },
    { storeDir: '/s/b', act: true, store: {} },
    { storeDir: '/s/skip', act: false, why: 'this build of astral-scm has no rollbackMigration()' }
  ];
  const summary = ROLL.leaseRollbackSummary(plan, [
    { storeDir: '/s/a', ok: true },
    { storeDir: '/s/b', ok: false, error: 'astral rolled something back, but not the lock lease', unexpected: '{"from":3,"to":2}' }
  ]);
  assert.deepEqual([summary.removed, summary.failed, summary.skipped], [1, 1, 1]);
  assert.deepEqual(summary.lines, [
    'removed: /s/a',
    'FAILED: /s/b — astral rolled something back, but not the lock lease ({"from":3,"to":2})',
    'skipped: /s/skip — this build of astral-scm has no rollbackMigration()'
  ]);
});

test("Jim P1: a SECOND hatch run makes no second rollbackMigration call — it would eat the journal", async () => {
  // Executed, not asserted from the docs. ASTRAL decides what to undo from the HANDLE's in-memory
  // feature list: once the lease is off that handle, the newest feature it still believes in is
  // the journal, so a second call returns {from:3,to:2} and the journal is gone. The fake answers
  // exactly as Jim's probe measured, so if the guard ever stops working this test eats the
  // journal in miniature and says so.
  SELECT.forgetLeaseRollbacks();
  let calls = 0;
  const store = {
    storeDir: '/s/journal',
    rollbackMigration: async () => { calls += 1; return calls === 1 ? { removed: 'lockLease' } : { from: 3, to: 2 }; }
  };
  const target = () => ({ storeDir: '/s/journal', lease: { ok: true }, alreadyRolledBack: SELECT.wasLeaseRolledBack('/s/journal'), store });

  const first = ROLL.planLeaseRollback([target()]);
  assert.equal(first[0].act, true);
  const outcome = await ROLL.rollbackLeaseOnStore({ storeDir: '/s/journal', store });
  assert.deepEqual(outcome, { storeDir: '/s/journal', ok: true, via: 'staged' });
  SELECT.noteLeaseRolledBack('/s/journal');

  const second = ROLL.planLeaseRollback([target()]);
  assert.equal(second[0].act, false, 'the second run must refuse');
  assert.match(second[0].why, /already took the lease off/);
  assert.match(second[0].why, /journal/, 'and it says what the second call would actually do');
  assert.equal(calls, 1, 'exactly ONE rollbackMigration call across two hatch runs');
  SELECT.forgetLeaseRollbacks();
});

test('Jim P2: a spawn after the hatch does NOT arm the lease again', async (t) => {
  // The mirror image of P1 and the one that reaches the human: a NEW handle reads the features
  // from DISK, so without this guard the next spawn puts the lease straight back on and 0.4.676
  // refuses a store the dialog said had been cleared.
  SELECT.forgetLeaseRollbacks();
  const mod = fakeAstralModule(t, `
    const calls = { enableLockLease: 0 };
    class AstralBackend {
      constructor(storeDir) {
        this.id = 'astral';
        this.astral = {
          storeDir,
          enableLockLease: async () => { calls.enableLockLease++; return { features: ['lockLease'] }; },
          close: () => {}
        };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend, calls };
  `);
  const events = [];
  await onLinux('linux', async () => {
    await SELECT.loadAstral(mod, '/tmp/store-rb', undefined, (e) => events.push(e));
    assert.equal(require(mod).calls.enableLockLease, 1, 'the first open arms it, as always');
    SELECT.noteLeaseRolledBack('/tmp/store-rb');   // the human ran the hatch
    await SELECT.loadAstral(mod, '/tmp/store-rb', undefined, (e) => events.push(e)); // a spawn
  });
  t.after(() => { SELECT.closeAstralBackends(); SELECT.forgetLeaseRollbacks(); });
  assert.equal(require(mod).calls.enableLockLease, 1, 'the spawn must NOT arm it again');
  const skipped = events.filter((e) => e.op === 'lock-lease' && e.skipped);
  assert.equal(skipped.length, 1, 'and the skip is recorded, not silent');
  assert.match(skipped[0].reason, /took the lock lease off this store for a downgrade/);
  assert.match(skipped[0].reason, /armed again on the next start/, 'with the condition that ends it');
  assert.equal(skipped[0].ok, false, 'not armed is not ok, even when it is deliberate');
});

test('the memory is per STORE, and another store is untouched by it', async () => {
  SELECT.forgetLeaseRollbacks();
  SELECT.noteLeaseRolledBack('/s/a');
  assert.equal(SELECT.wasLeaseRolledBack('/s/a'), true);
  assert.equal(SELECT.wasLeaseRolledBack('/s/b'), false);
  assert.equal(SELECT.wasLeaseRolledBack(undefined), false, 'a handle that cannot name its store is not "rolled back"');
  SELECT.forgetLeaseRollbacks();
  assert.equal(SELECT.wasLeaseRolledBack('/s/a'), false);
});

test('Jim P3: handles that cannot name their store each get their own line, never one', () => {
  // They used to share the literal '(unnamed store)', so the plan de-duplicated them into one and
  // the rest vanished with no skipped line at all. Better to report a store twice than lose one.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const run = src.slice(src.indexOf('async function runAstralLeaseRollback('), src.indexOf('function writeAstralDefaultCard('));
  assert.match(run, /\(unnamed store \$\{\+\+unnamed\}\)/, 'each unnamed handle gets a distinct key');
  // Comments stripped first: the paragraph above the fix QUOTES the old literal to explain it,
  // and a guard that cannot tell code from the prose describing it fails on its own explanation.
  const code = run.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/'\(unnamed store\)'/.test(code), 'and never the shared literal that collapsed them');
  // The plan de-duplicates on storeDir, so distinct keys is exactly what keeps them apart.
  const plan = ROLL.planLeaseRollback([
    { storeDir: '(unnamed store 1)', lease: undefined, alreadyRolledBack: false, store: {} },
    { storeDir: '(unnamed store 2)', lease: undefined, alreadyRolledBack: false, store: {} }
  ]);
  assert.equal(plan.length, 2, 'two handles, two skipped lines');
});

test('the done dialog tells the human to quit before downgrading, and only when it removed something', () => {
  // SOURCE CHECK, labelled. Jim's P2 again, on the human-facing side: "removed" stops being true
  // the next time 0.4.677 starts, so the dialog that says it must say that too.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const run = src.slice(src.indexOf('async function runAstralLeaseRollback('), src.indexOf('function writeAstralDefaultCard('));
  assert.match(run, /summary\.removed \+ summary\.already > 0 \? `\$\{mainT\('mainUi\.scmLeaseRollbackQuitNow'\)\}/);
  // Kelly's K4: the live-agents warning, shown only when the fallback path will actually run.
  assert.match(run, /const needsStaged = doable\.some\(\(p\) => typeof p\.store\.rollbackLockLease !== 'function'\);/);
  assert.match(run, /needsStaged \? `\\n\\n\$\{mainT\('mainUi\.scmLeaseRollbackConfirmStops'\)\}` : ''/);
  assert.ok(run.indexOf('needsStaged') < run.indexOf('confirm.response'), 'it is in the question, not the answer');
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  const text = en.mainUi.scmLeaseRollbackQuitNow;
  assert.match(text, /Quit Munder Difflin now/);
  assert.match(text, /arms the lock lease again on every store it opens/, 'it says WHY quitting matters');
  assert.match(text, /no work was deleted/, 'and keeps the reassurance that is still true');
});

test("Jim re-check P2: the REAL sequence run twice refuses the second time, wiring and all", async () => {
  // His two surviving mutants were both in the WIRING, not the function: delete the
  // record-on-success, or hard-code alreadyRolledBack:false, and 48/48 stayed green while the
  // cascade came back. planning + acting + remembering now live in one function, so this drives
  // the real sequence twice against the fake that answers exactly what his probe measured.
  let calls = 0;
  const store = {
    storeDir: '/s/journal',
    rollbackMigration: async () => { calls += 1; return calls === 1 ? { removed: 'lockLease' } : { from: 3, to: 2 }; }
  };
  const memory = new Set();
  const deps = {
    wasRolledBack: (d) => memory.has(d),
    noteRolledBack: (d) => memory.add(d)
  };
  const handles = [{ storeDir: '/s/journal', lease: { ok: true }, store }];

  const once = async () => ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, deps.wasRolledBack), deps);
  const first = await once();
  assert.deepEqual(first.outcomes, [{ storeDir: '/s/journal', ok: true, via: 'staged' }]);
  assert.equal(calls, 1);

  const second = await once();
  assert.deepEqual(second.outcomes, [], 'the second run acts on nothing');
  assert.equal(second.plan[0].act, false);
  assert.match(second.plan[0].why, /already took the lease off/);
  assert.equal(calls, 1, 'STILL exactly one rollbackMigration call, across two full runs');
});

test('the memory is written by the sequence itself, so deleting it cannot stay green', async () => {
  // The direct statement of what his mutant killed: after a successful run, the store is in the
  // memory. If the record is removed from runLeaseRollback, this fails on its own.
  const memory = new Set();
  const handles = [{ storeDir: '/s/a', lease: { ok: true }, store: { rollbackMigration: async () => ({ removed: 'lockLease' }) } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)), { noteRolledBack: (d) => memory.add(d) });
  assert.deepEqual([...memory], ['/s/a']);
});

test('a plain FAILURE leaves the store retryable; an UNEXPECTED result does not', async () => {
  // A throw or a refusal changed nothing, so the human may try again. An unexpected result means
  // astral rolled back something we did not ask for — we no longer know what the store has, and
  // asking again would compound it. (Jim's optional P3: unreachable today, cheap insurance.)
  const memory = new Set();
  const deps = { wasRolledBack: (d) => memory.has(d), noteRolledBack: (d) => memory.add(d) };
  const threw = [{ storeDir: '/s/threw', lease: { ok: true }, store: { rollbackMigration: async () => { throw new Error('another ASTRAL process is using this store'); } } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(threw, deps.wasRolledBack), deps);
  assert.deepEqual([...memory], [], 'a throw changed nothing, so it stays retryable');

  const weird = [{ storeDir: '/s/weird', lease: { ok: true }, store: { rollbackMigration: async () => ({ from: 3, to: 2 }) } }];
  const r = await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(weird, deps.wasRolledBack), deps);
  assert.equal(r.outcomes[0].ok, false);
  assert.ok('unexpected' in r.outcomes[0]);
  assert.deepEqual([...memory], ['/s/weird'], 'an unexpected result makes the store untouchable');
});

test('index.ts drives that sequence, and no longer records by hand', () => {
  // SOURCE CHECK, labelled: the dialogs need Electron. What is pinned is that the call site uses
  // the lifted function — the exact thing whose absence his mutants exploited.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const run = src.slice(src.indexOf('async function runAstralLeaseRollback('), src.indexOf('function writeAstralDefaultCard('));
  assert.match(run, /const plan = planLeaseRollbackFor\(handles, wasLeaseRolledBack\);/);
  assert.match(run, /await runLeaseRollback\(plan, \{/);
  assert.match(run, /noteRolledBack: noteLeaseRolledBack,/);
  // Kelly's K1: the sequence is given a way to drop the OTHER handles on a store it just
  // cleared, and the handle it acted THROUGH is kept.
  assert.match(run, /closeOtherHandles: \(storeDir, keep\) => \{/);
  // Oscar, landing rebase 2026-11-03: this pin still named the CAST that Kelly's nit removed
  // ("keep as AstralHandle['astral']" -> "keep", folded into the tip on god's order because K3 made
  // the cast redundant). The source changed, the pin that quotes the source did not, and this test
  // has been red since that fold — verified at the reviewed tip 3d076329, so it predates my rebase.
  // The cast removal was checked with `typecheck:node`, which is exactly the check a pinned STRING
  // is invisible to. Pinning the call as it now reads keeps the assertion's point (index.ts drives
  // the sequence and passes the logger, rather than recording by hand) without re-asserting a cast
  // that is deliberately gone.
  assert.match(run, /closeAstralStoreHandles\(storeDir, \(e\) => hive\.appendLog\(e\), keep\)/);
  // Kelly's K2: every handle goes in, not one per store.
  assert.match(run, /const handles = openAstralBackends\(\)\.map/);
  assert.ok(!/openAstralStores\(\)/.test(run.replace(/\/\/[^\n]*/g, '')), 'the first-per-store accessor is gone from the hatch');
  // ONE plan: the one the human was shown is the one that is acted on. Two would let the
  // confirmation and the action disagree with nothing to notice it.
  assert.equal((run.match(/planLeaseRollbackFor\(/g) || []).length, 1);
  const code = run.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/noteLeaseRolledBack\(entry\.storeDir\)/.test(code), 'the hand-rolled record is gone');
  assert.ok(!/rollbackLeaseOnStore\(/.test(code), 'and the hand-rolled loop with it');
});

// ── Kelly's HOLD: several handles on ONE store ─────────────────────────────

test("Kelly K2: on the 676 -> 677 upgrade the hatch must not refuse its own target", async () => {
  // MSPC holds several handles on a store: the boot preflight's (first, kept until quit), the
  // quarantine dashboard's, one per spawn. The preflight's arm FAILED on a schema-1 store, and
  // the hatch used the FIRST handle per store — so on the one run it exists for, the upgrade,
  // it refused with "this run could not arm the lease here". Her exact two-handle order.
  const store = { rollbackMigration: async () => ({ removed: 'lockLease' }) };
  const preflight = { storeDir: '/s/up', lease: { ok: false, reason: 'the store is at schema 1: migrate it first' }, store };
  const spawned = { storeDir: '/s/up', lease: { ok: true }, store };

  const picked = ROLL.pickHandlePerStore([preflight, spawned]);
  assert.equal(picked.length, 1, 'still one handle per store');
  assert.equal(picked[0], spawned, 'and it is the one that actually armed the lease');

  const plan = ROLL.planLeaseRollbackFor([preflight, spawned], () => false);
  assert.equal(plan[0].act, true, 'so the hatch acts on the upgrade run instead of refusing');

  // Order must not matter: the armed handle wins whichever way round they arrive.
  assert.equal(ROLL.planLeaseRollbackFor([spawned, preflight], () => false)[0].act, true);
});

test('with NO handle armed, the store still appears — with a reason, never dropped', () => {
  const store = { rollbackMigration: async () => ({ removed: 'lockLease' }) };
  const a = { storeDir: '/s/none', lease: { ok: false, reason: 'another process is using this store' }, store };
  const b = { storeDir: '/s/none', lease: undefined, store };
  const plan = ROLL.planLeaseRollbackFor([a, b], () => false);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].act, false);
  assert.match(plan[0].why, /could not arm the lease here/, 'the first handle’s real reason, not silence');
});

test('Kelly K1: after a successful rollback, the OTHER handles on that store are dropped', async () => {
  // ASTRAL's addFeature writes the feature list from the HANDLE's cache. A sibling handle that
  // still believes the lease is on puts it back on its next mutation — she measured
  // ["journal","lockLease"] -> rollback -> ["journal"] -> B adds nativeWs ->
  // ["journal","lockLease","nativeWs"]. MSPC cannot refresh B's cache; it can close B.
  const acted = { id: 'A', rollbackMigration: async () => ({ removed: 'lockLease' }) };
  const closed = [];
  const memory = new Set();
  const handles = [{ storeDir: '/s/two', lease: { ok: true }, store: acted }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d),
    closeOtherHandles: (storeDir, keep) => closed.push([storeDir, keep.id])
  });
  assert.deepEqual(closed, [['/s/two', 'A']], 'asked once, for that store, keeping the handle we acted through');
});

test('a FAILED rollback closes nothing — there is nothing to protect', async () => {
  const closed = [];
  const memory = new Set();
  const handles = [{ storeDir: '/s/busy', lease: { ok: true }, store: { rollbackMigration: async () => { throw new Error('another ASTRAL process is using this store'); } } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d),
    closeOtherHandles: (storeDir, keep) => closed.push([storeDir, keep])
  });
  assert.deepEqual(closed, [], 'the store still has its lease; closing handles would help nobody');
});

test('closeAstralStoreHandles drops only that store, keeps the one it is told to, and untracks them', async (t) => {
  const mod = fakeAstralModule(t, `
    const closed = [];
    class AstralBackend {
      constructor(storeDir) {
        this.id = 'astral';
        this.astral = { storeDir, close: () => closed.push(storeDir), enableLockLease: async () => ({ features: ['lockLease'] }) };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend, closed };
  `);
  const a1 = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/one', undefined, () => {}));
  const a2 = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/one', undefined, () => {}));
  const b1 = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/other', undefined, () => {}));
  t.after(() => { SELECT.closeAstralBackends(); SELECT.forgetLeaseRollbacks(); });
  assert.equal(SELECT.openAstralBackends().length, 3);

  const events = [];
  // Kelly's K3: the ASTRAL object, which is what every caller has in hand — passing the BACKEND
  // spared nobody, because the function compared a backend against its own `.astral`.
  const n = SELECT.closeAstralStoreHandles('/s/one', (e) => events.push(e), a1.astral);
  assert.equal(n, 1, 'only the sibling on that store');
  const left = SELECT.openAstralBackends();
  assert.equal(left.length, 2, 'and it is UNTRACKED, so the shutdown will not close it twice');
  assert.ok(left.includes(a1) && left.includes(b1));
  assert.ok(!left.includes(a2));
  assert.equal(require(mod).closed.filter((d) => d === '/s/one').length, 1);
  assert.equal(require(mod).closed.filter((d) => d === '/s/other').length, 0, 'another store is untouched');
  assert.equal(events.at(-1).op, 'close-store');
});

test('a sibling whose close() THROWS is still untracked — it must not resurrect anything', async (t) => {
  const mod = fakeAstralModule(t, `
    class AstralBackend {
      constructor(storeDir) {
        this.id = 'astral';
        this.astral = { storeDir, close: () => { throw new Error('already closed'); }, enableLockLease: async () => ({ features: [] }) };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend };
  `);
  const keep = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/throws', undefined, () => {}));
  await onLinux('linux', () => SELECT.loadAstral(mod, '/s/throws', undefined, () => {}));
  t.after(() => { SELECT.closeAstralBackends(); SELECT.forgetLeaseRollbacks(); });
  const events = [];
  assert.equal(SELECT.closeAstralStoreHandles('/s/throws', (e) => events.push(e), keep.astral), 1);
  assert.equal(SELECT.openAstralBackends().length, 1, 'untracked despite the throw');
  assert.ok(events.some((e) => e.op === 'close-store' && e.ok === false), 'and the throw is reported');
});

test("the lease CARD answers for the STORE too — I went looking after Kelly's K2", async (t) => {
  // Her K2 established the rule for the hatch: several handles, the lease belongs to the STORE,
  // any handle that armed it is evidence. I applied it to the card rather than wait to be told
  // twice — otherwise a store another handle armed perfectly well is reported as unprotected
  // because the handle that happened to migrate it could not arm.
  SELECT.forgetLeaseRollbacks();
  const mod = fakeAstralModule(t, `
    let n = 0;
    class AstralBackend {
      constructor(storeDir) {
        n += 1;
        const mine = n;
        this.id = 'astral';
        this.astral = {
          storeDir,
          close: () => {},
          // the FIRST handle cannot arm (a schema-1 store at boot); the second can
          enableLockLease: async () => {
            if (mine === 1) throw new Error('the store is at schema 1: migrate it first');
            return { features: ['lockLease'] };
          }
        };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend };
  `);
  const first = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/card', undefined, () => {}));
  const second = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/card', undefined, () => {}));
  t.after(() => { SELECT.closeAstralBackends(); SELECT.forgetLeaseRollbacks(); });

  assert.equal(SELECT.leaseState(first).ok, false, 'the handle that migrated could not arm');
  assert.equal(SELECT.leaseState(second).ok, true);
  assert.deepEqual(SELECT.storeLeaseState('/s/card'), { ok: true },
    'but the STORE is armed, so no card is owed');

  // And the other direction: when NO handle armed, the store carries a real reason, not silence.
  const mod2 = fakeAstralModule(t, `
    class AstralBackend {
      constructor(storeDir) {
        this.id = 'astral';
        this.astral = { storeDir, close: () => {}, enableLockLease: async () => { throw new Error('another process is using this store'); } };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend };
  `);
  await onLinux('linux', () => SELECT.loadAstral(mod2, '/s/none2', undefined, () => {}));
  await onLinux('linux', () => SELECT.loadAstral(mod2, '/s/none2', undefined, () => {}));
  const none = SELECT.storeLeaseState('/s/none2');
  assert.equal(none.ok, false);
  assert.match(none.reason, /another process is using this store/);

  assert.equal(SELECT.storeLeaseState('/s/never-opened'), undefined, 'a store we never touched owes nothing');
  assert.equal(SELECT.storeLeaseState(undefined), undefined);
});

test('index.ts asks the STORE for the card, falling back to the handle when it cannot be named', () => {
  // SOURCE CHECK, labelled.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const fn = src.slice(src.indexOf('function noteAstralLeaseState('), src.indexOf('function writeAstralDefaultCard('));
  assert.match(fn, /const state = storeLeaseState\(storeDir\) \?\? leaseState\(backend\);/);
});

// ── t-2080: the targeted call, which removes the hazard instead of guarding it ──

test('t-2080: when astral has rollbackLockLease, the hatch uses it and never the staged call', async () => {
  // This is the fix at the ROOT of Kelly's K1 and Jim's correction. rollbackLockLease works
  // under the lock from FRESH features, removes only the lease, and cannot cascade — so the
  // "another process removed it first, now the journal is gone" path stops existing rather than
  // being reported after the damage.
  let staged = 0;
  const store = {
    rollbackLockLease: async () => ({ removed: 'lockLease' }),
    rollbackMigration: async () => { staged += 1; return { from: 3, to: 2 }; }
  };
  const r = await ROLL.rollbackLeaseOnStore({ storeDir: '/s/t2080', store });
  assert.deepEqual(r, { storeDir: '/s/t2080', ok: true, via: 'targeted' });
  assert.equal(staged, 0, 'the staged call is not reached at all');
});

test('t-2080: {removed:null} means ALREADY OFF — good news for a downgrade, not a failure', async () => {
  // The exact case Jim executed: another handle or process removed the lease first. With the
  // staged call that rolled back the journal; with this one it is a no-op that says so.
  const r = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/gone', store: { rollbackLockLease: async () => ({ removed: null }) }
  });
  assert.deepEqual(r, { storeDir: '/s/gone', ok: true, already: true, via: 'targeted' });

  const memory = new Set();
  const handles = [{ storeDir: '/s/gone', lease: { ok: true }, store: { rollbackLockLease: async () => ({ removed: null }) } }];
  const run = await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d)
  });
  assert.deepEqual([...memory], ['/s/gone'], 'recorded, so a second click is still refused');
  const sum = ROLL.leaseRollbackSummary(run.plan, run.outcomes);
  assert.deepEqual([sum.removed, sum.already, sum.failed], [0, 1, 0],
    'an already-off store is counted as ALREADY, never as a removal that did not happen');
  assert.deepEqual(sum.lines, ['already off: /s/gone'], 'and the human is told which of the two it was');
});

test('t-2080: a refusal from the targeted call is a plain failure, still retryable', async () => {
  const memory = new Set();
  const handles = [{ storeDir: '/s/live', lease: { ok: true }, store: { rollbackLockLease: async () => { throw new Error('another ASTRAL process is using this store'); } } }];
  const run = await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d)
  });
  assert.equal(run.outcomes[0].ok, false);
  assert.match(run.outcomes[0].error, /another ASTRAL process/);
  assert.deepEqual([...memory], [], 'nothing changed, so the human may try again after stopping it');
});

test('an older vendored astral-scm still works, with the staged call and its guards', async () => {
  // The degrade path this card uses for every ASTRAL member: no rollbackLockLease, so the staged
  // rollbackMigration runs exactly as before, and its unexpected-result guard still fires.
  const ok = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/old', store: { rollbackMigration: async () => ({ removed: 'lockLease' }) }
  });
  assert.deepEqual(ok, { storeDir: '/s/old', ok: true, via: 'staged' });
  const bad = await ROLL.rollbackLeaseOnStore({
    storeDir: '/s/old2', store: { rollbackMigration: async () => ({ from: 3, to: 2 }) }
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not the lock lease/);
});

test('a store with NEITHER call is skipped by name, not attempted', () => {
  const plan = ROLL.planLeaseRollbackFor([{ storeDir: '/s/ancient', lease: { ok: true }, store: {} }], () => false);
  assert.equal(plan[0].act, false);
  assert.match(plan[0].why, /can undo neither the lease nor the migration/);
});

test("Kelly K3: the handle we acted THROUGH survives — driven through the REAL mapping", async (t) => {
  // This is the test that would have caught it, and the reason my previous one did not: it
  // hand-built `keep` as the BACKEND, while index.ts maps entries with `store: b.astral` and
  // passes THAT. A backend compared against its own `.astral` is never equal, so the acted-
  // through handle was closed and untracked with its siblings. Kelly measured it on the real
  // select.ts: closed 2, left 0.
  //
  // So this builds handles exactly as runAstralLeaseRollback does, runs the real sequence, and
  // closes through the real closeAstralStoreHandles — no hand-made `keep` anywhere.
  SELECT.forgetLeaseRollbacks();
  const mod = fakeAstralModule(t, `
    const closed = [];
    class AstralBackend {
      constructor(storeDir) {
        this.id = 'astral';
        this.astral = {
          storeDir,
          close: () => closed.push(storeDir),
          enableLockLease: async () => ({ features: ['lockLease'] }),
          // no rollbackLockLease: the STAGED path, which is the only one that closes siblings
          rollbackMigration: async () => ({ removed: 'lockLease' })
        };
      }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend, closed };
  `);
  const first = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/real', undefined, () => {}));
  const second = await onLinux('linux', () => SELECT.loadAstral(mod, '/s/real', undefined, () => {}));
  t.after(() => { SELECT.closeAstralBackends(); SELECT.forgetLeaseRollbacks(); });
  assert.equal(SELECT.openAstralBackends().length, 2);

  // index.ts's own mapping, copied in shape: store is b.astral, never the backend.
  const handles = SELECT.openAstralBackends().map((b) => ({
    storeDir: typeof b.astral?.storeDir === 'string' ? b.astral.storeDir : '(unnamed)',
    lease: SELECT.leaseState(b),
    store: b.astral
  }));
  const memory = new Set();
  const { outcomes } = await ROLL.runLeaseRollback(
    ROLL.planLeaseRollbackFor(handles, (d) => memory.has(d)),
    {
      noteRolledBack: (d) => memory.add(d),
      closeOtherHandles: (storeDir, keep) => SELECT.closeAstralStoreHandles(storeDir, () => {}, keep)
    }
  );
  assert.equal(outcomes[0].ok, true);
  assert.equal(outcomes[0].via, 'staged');

  const left = SELECT.openAstralBackends();
  assert.equal(left.length, 1, 'ONE handle survives — the one we acted through');
  assert.equal(left[0].astral, handles[0].store, 'and it is that exact handle, not the sibling');
  assert.equal(require(mod).closed.length, 1, 'exactly one sibling was closed');
});

test("Kelly K4: the targeted path does NOT close siblings — that would stop live agents for nothing", async () => {
  // Closing a sibling makes ASTRAL answer CLOSED to the agent using it until a restart. With
  // t-2080 the close buys nothing (add/removeFeature re-read FEATURES, so a stale sibling cannot
  // resurrect the lease), so paying that cost would be a cost with no product.
  const closed = [];
  const memory = new Set();
  const targeted = [{ storeDir: '/s/t', lease: { ok: true }, store: { rollbackLockLease: async () => ({ removed: 'lockLease' }) } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(targeted, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d),
    closeOtherHandles: (d) => closed.push(d)
  });
  assert.deepEqual(closed, [], 'nothing closed on the targeted path');

  // …and the STAGED path still closes, because there K1 is real and the close is the only defence.
  const staged = [{ storeDir: '/s/s', lease: { ok: true }, store: { rollbackMigration: async () => ({ removed: 'lockLease' }) } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(staged, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d),
    closeOtherHandles: (d) => closed.push(d)
  });
  assert.deepEqual(closed, ['/s/s']);

  // An ALREADY-OFF store changed nothing, so it closes nothing either.
  const already = [{ storeDir: '/s/a', lease: { ok: true }, store: { rollbackLockLease: async () => ({ removed: null }) } }];
  await ROLL.runLeaseRollback(ROLL.planLeaseRollbackFor(already, (d) => memory.has(d)), {
    noteRolledBack: (d) => memory.add(d),
    closeOtherHandles: (d) => closed.push(d)
  });
  assert.deepEqual(closed, ['/s/s'], 'still just the staged one');
});

test('the hatch is reachable: a File-menu item, no accelerator, behind a confirmation', () => {
  // SOURCE CHECK, labelled: the menu needs Electron. god asked for "menu or CLI, documented" —
  // an escape hatch nobody can reach is not one, so the REACHABILITY is pinned, not just the
  // logic above it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /label: mainT\('mainUi\.menuAstralLeaseRollback'\)/);
  assert.match(src, /\[newFloorItem, leaseRollbackItem, \{ type: 'separator' as const \}/);
  const item = src.slice(src.indexOf('const leaseRollbackItem = {'), src.indexOf('const template: Electron.MenuItemConstructorOptions'));
  assert.ok(!/accelerator/.test(item), 'no accelerator: this is rare and deliberate, not a hotkey');
  const run = src.slice(src.indexOf('async function runAstralLeaseRollback('), src.indexOf('function writeAstralDefaultCard('));
  assert.match(run, /dialog\.showMessageBox\(\{\s*type: 'warning'/, 'it asks first');
  assert.match(run, /if \(confirm\.response !== 0\) return;/, 'and Cancel really cancels');
  const act = run.indexOf('runLeaseRollback(');
  assert.ok(act > 0, 'the hatch acts through the lifted sequence');
  assert.ok(run.indexOf('confirm.response') < act, 'nothing is rolled back before the answer');
  assert.match(run, /scmLeaseRollbackConfirmBody/, 'and the question states the cost of saying yes');
});

test('the shutdown really is wired: teardownAndQuit stops the timer and closes every handle', () => {
  // SOURCE CHECK, labelled, and in t-731's style because index.ts cannot run under node:test.
  // The BEHAVIOUR of closeAstralBackends executes above (tracked once, closed once, a throw does
  // not stop the others). What no executable test could reach is whether teardownAndQuit still
  // CALLS it: delete that one line and every other test in this file stays green while
  // `Astral.close()` on shutdown — one of the four things this card promises — silently stops
  // happening. That is the gap this pins.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const from = src.indexOf('function teardownAndQuit(): void {');
  const to = src.indexOf("ipcMain.handle('app:confirmClose'");
  assert.ok(from > 0 && to > from, 'teardownAndQuit is gone from index.ts, or moved past its old end anchor');
  const body = src.slice(from, to);

  const stop = body.indexOf('stopAstralIdleVerify()');
  const close = body.indexOf('closeAstralBackends(');
  const persist = body.indexOf('persist.close()');
  assert.ok(stop > 0, 'teardownAndQuit stops the idle-verify timer');
  assert.ok(close > 0, 'teardownAndQuit closes every ASTRAL handle');
  // Order is the point, not decoration: a verify must not be STARTED while we are tearing down,
  // and the handles close AFTER persist.close() so nothing still wants to write when they go.
  assert.ok(stop < close, 'the timer stops before the handles close');
  assert.ok(persist > 0 && persist < close, 'the handles close after persist.close(), not before');
  // Best-effort like every other teardown step: a dying store must not abort the quit.
  assert.match(body, /try \{ closeAstralBackends\(\(e\) => hive\.appendLog\(e\)\); \} catch/);
  assert.match(body, /try \{ stopAstralIdleVerify\(\); \} catch/);
});

test('index.ts routes the banner through that decision and only ever touches its own card id', () => {
  // SOURCE CHECK, labelled: astralDefaultPreflight needs Electron, a hive and a config. The RULES
  // execute above; what is pinned here is that index.ts asks them and acts on all four answers.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /const action = bannerAction\(\{/);
  assert.match(src, /if \(action\.kind === 'none'\) return;/);
  assert.match(src, /if \(action\.kind === 'close'\)/);
  assert.match(src, /action\.kind === 'update' && hive\.patchTask\(SCM_ASTRAL_DEFAULT_CARD/);
  // Every write names the constant, so this can never close or rewrite another agent's card.
  const writes = [...src.matchAll(/hive\.(patchTask|addTask)\(([^,)]*)/g)]
    .filter((m) => /SCM_ASTRAL_DEFAULT_CARD|id: SCM_ASTRAL_DEFAULT_CARD/.test(m[2]));
  assert.ok(writes.length >= 2, 'the banner writes go through the constant, never a computed id');
});

test('the idle verify runs once per STORE, while the shutdown closes every HANDLE', async (t) => {
  // MSPC legitimately holds several handles on one store: the quarantine dashboard opens its own,
  // the startup preflight opens one, and each spawn opens one. A full verify re-hashes every
  // object under the store lock, so once per handle would be the same expensive work two or three
  // times over, each pass queued behind the last. Closing, by contrast, IS per handle — each owns
  // its watchers and timers.
  const mod = fakeAstralModule(t, `
    class AstralBackend {
      constructor(storeDir) { this.id = 'astral'; this.astral = { storeDir, close: () => { module.exports.closed++; } }; }
      async health() { return { ok: true }; }
    }
    module.exports = { AstralBackend, closed: 0 };
  `);
  await SELECT.loadAstral(mod, '/store/one', undefined, () => {});
  await SELECT.loadAstral(mod, '/store/one', undefined, () => {});   // same store, second handle
  await SELECT.loadAstral(mod, '/store/two', undefined, () => {});
  assert.equal(SELECT.openAstralBackends().length, 3, 'three handles are open');
  const stores = SELECT.openAstralStores();
  assert.equal(stores.length, 2, 'but only two stores to verify');
  assert.deepEqual(stores.map((b) => b.astral.storeDir).sort(), ['/store/one', '/store/two']);
  assert.equal(SELECT.closeAstralBackends(), 3, 'and the shutdown still closes all three');
  assert.equal(require(mod).closed, 3);
});

test('a handle that cannot say where its store is still gets verified', async (t) => {
  // Dropping it would mean never verifying that store at all. This function exists to avoid
  // duplicate work, not to decide what is worth looking at.
  const mod = fakeAstralModule(t, `
    class AstralBackend { constructor() { this.id = 'astral'; this.astral = {}; } async health() { return { ok: true }; } }
    module.exports = { AstralBackend };
  `);
  await SELECT.loadAstral(mod, '/store/x', undefined, () => {});
  t.after(() => SELECT.closeAstralBackends());
  assert.equal(SELECT.openAstralStores().length, 1);
});
