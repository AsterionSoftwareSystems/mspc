'use strict';

/**
 * t-655: memory condensation aborted 3.5x more often than it succeeded (476 vs 135 in
 * log.jsonl), and every abort is a wasted summarize LLM call on that agent's budget.
 *
 * ROOT CAUSE (measured, not assumed): `shouldCondense` read bytes and section count
 * ALONE — it was stateless, so it could not know the previous attempt had failed, and
 * re-bought the identical failure on the next tick against identical content. The
 * evidence: replaying every abort that carries `oldBytes`, 178 of 276 consecutive
 * aborts fired on a file that had not grown by ONE BYTE; the median growth between
 * consecutive aborts is 0.
 *
 * THE FIX is outcome-awareness, with the growth threshold as its supporting guard:
 * after a failure, do not re-attempt until the file has grown by `retryGrowthBytes`
 * (4 KB in production — between p75 = 2,239 B and p90 = 6,617 B of the real growth
 * distribution), OR `retryCooldownMs` has passed. The cooldown exists because a growth
 * gate alone would starve a file whose failure was TRANSIENT (timeout / no assistant
 * response — 48 of the 194 summarize-failures) and which then stopped growing.
 *
 * Harness idiom is t-584's: transpile the REAL reflect.ts with `./hiddenClaude` stubbed,
 * so the "Haiku call" is controlled and counted, against a real temp directory. The
 * final test loads a MUTANT with the gate deleted, so these tests prove they can FAIL.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const REFLECT_FILE = path.join(root, 'src/main/reflect.ts');
const REAL_SOURCE = fs.readFileSync(REFLECT_FILE, 'utf8');

/** The one line that makes the trigger outcome-aware. Deleting it is the mutant. */
const GATE_LINE = '    if (!this.pastLastFailure(id, bytes, s, now)) return false;\n';

function loadReflect(runHiddenClaude, source = REAL_SOURCE) {
  const out = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: REFLECT_FILE
  });
  const stubs = { './hiddenClaude': { runHiddenClaude } };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (stubs[r] ? stubs[r] : require(r)));
  return mod.exports;
}

/** sectionTrigger 1 so the AUTONOMOUS path fires (t-584 drives the manual path instead).
 *  A 1 h cooldown means "effectively never" for the growth tests; the cooldown test
 *  overrides it to 0 rather than mocking a clock. */
const BASE = {
  enabled: true, intervalMs: 999_999, byteTriggerPct: 100, sectionTrigger: 1,
  recentKeep: 1, minBytes: 0, retryGrowthBytes: 4096, retryCooldownMs: 3_600_000
};
const settings = (over = {}) => ({ ...BASE, ...over });

function fixture() {
  return [
    '# Memory — Testy (testy-1)', '',
    '## 📌 Durable facts (pinned — never condensed)', '',
    'A pinned fact.', '',
    '## 🗜 Condensed history', '',
    'The old condensed summary.', '',
    '## Recent', '',
    '## Section A', 'content A', '',
    '## Section B', 'content B', '',
    '## Section C', 'content C', ''
  ].join('\n');
}

function setupHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't655-'));
  const dir = path.join(home, 'hive', 'agents', 'testy-1');
  fs.mkdirSync(dir, { recursive: true });
  const mem = path.join(dir, 'memory.md');
  fs.writeFileSync(mem, fixture(), 'utf8');
  return { home, mem };
}

function reflector(Reflect, home, s, log = []) {
  return {
    instance: new Reflect.MemoryReflector(() => home, () => 'claude', () => ({}), () => s, (e) => log.push(e)),
    log
  };
}

/** Grow memory.md by at least `n` bytes, as a real appended section. */
function grow(mem, n) {
  fs.appendFileSync(mem, '\n## Grown\n' + 'x'.repeat(n) + '\n');
}

/** Append EXACTLY `n` bytes, so a boundary can be pinned to the byte. */
function growExact(mem, n) {
  const head = '\n## G\n';
  if (n <= head.length) throw new Error('growExact needs n > ' + head.length);
  const before = fs.statSync(mem).size;
  fs.appendFileSync(mem, head + 'x'.repeat(n - head.length));
  const after = fs.statSync(mem).size;
  if (after - before !== n) throw new Error('growExact grew by ' + (after - before) + ', wanted ' + n);
}

/** Grow by `n` bytes spread over several sections, so the bulk lands in sections that
 *  will be EVICTED rather than in the single newest one that recentKeep holds verbatim.
 *  With all the weight in the kept section a condense shrinks by ~2%, and verify's
 *  "actually smaller" rule (newBytes < oldBytes * 0.95) correctly rejects it as
 *  not-smaller — a real abort mode, but not the one a given test is about. */
function growEvictable(mem, n, parts = 3) {
  const each = Math.ceil(n / parts);
  let out = '';
  for (let i = 0; i < parts; i++) out += '\n## Bulk ' + i + '\n' + 'x'.repeat(each) + '\n';
  fs.appendFileSync(mem, out);
}

const failing = () => async () => { throw new Error('condense: response contained no parseable JSON'); };
const succeeding = () => async () => ({ ok: true, text: JSON.stringify({ condensed: 'TINY', hoist: [] }) });

// ── the defect itself ────────────────────────────────────────────────────────

test('a1: after a failure, an UNCHANGED file is not re-attempted — the wasted call is not re-bought', async () => {
  const { home, mem } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('condense: response contained no parseable JSON'); });
    const { instance, log } = reflector(Reflect, home, settings());

    await instance.reflectNow();
    assert.equal(calls, 1, 'the first attempt must happen');
    assert.ok(log.some((e) => e.kind === 'condense-abort' && e.reason === 'summarize-failed'), 'it aborted');

    await instance.reflectNow();
    await instance.reflectNow();
    assert.equal(calls, 1, 'an unchanged file must NOT buy the same failure again');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a2: growth BELOW the threshold is still not enough', async () => {
  const { home, mem } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const { instance } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    assert.equal(calls, 1);
    grow(mem, 100);
    await instance.reflectNow();
    assert.equal(calls, 1, '100 bytes of growth must not re-open a 4 KB gate');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a3: growth AT OR ABOVE the threshold re-opens the gate — new content deserves a new call', async () => {
  const { home, mem } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const { instance } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    assert.equal(calls, 1);
    grow(mem, 5000);
    await instance.reflectNow();
    assert.equal(calls, 2, 'a materially grown file must be re-attempted');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a4: the cooldown is the escape hatch — a transient failure retries without growth', async () => {
  const { home } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('hidden session timed out'); });
    const { instance } = reflector(Reflect, home, settings({ retryCooldownMs: 0 }));
    await instance.reflectNow();
    await instance.reflectNow();
    assert.equal(calls, 2, 'an expired cooldown must re-attempt even on an unchanged file');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a5: a SUCCESSFUL condense clears the record — a later SMALL growth is not still gated', async () => {
  const { home, mem } = setupHome();
  try {
    // fail -> grow past the gate -> succeed -> then grow by LESS than the gate. Only a
    // record that was cleared on success lets that last attempt through, so this isolates
    // the clearing itself rather than the threshold. (Counting summarize calls right after
    // a success would measure nothing: the condensed file has one recent section left, so
    // the next pass returns 'nothing-to-evict' BEFORE the LLM call.)
    let calls = 0;
    const Reflect = loadReflect(async () => {
      calls++;
      if (calls === 1) throw new Error('condense: response contained no parseable JSON');
      return { ok: true, text: JSON.stringify({ condensed: 'TINY', hoist: [] }) };
    });
    const { instance, log } = reflector(Reflect, home, settings());

    await instance.reflectNow();                 // 1: fails, record set
    assert.equal(calls, 1);
    growEvictable(mem, 5000);
    await instance.reflectNow();                 // 2: grown past the gate, succeeds
    assert.equal(calls, 2);
    assert.ok(log.some((e) => e.kind === 'condense'), 'the second attempt really condensed');

    // Two small sections: enough for evict > 0, far less than the 4 KB gate.
    fs.appendFileSync(mem, '\n## Later one\nsmall\n\n## Later two\nsmall\n');
    await instance.reflectNow();                 // 3: only reachable if the record was cleared
    assert.equal(calls, 3, 'a success must clear the record — otherwise this small growth stays gated forever');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a6: a MANUAL on-demand run bypasses the gate — an operator is never told to wait for growth', async () => {
  const { home } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const { instance } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    assert.equal(calls, 1);
    await instance.reflectNow();
    assert.equal(calls, 1, 'the autonomous path is gated...');
    await instance.reflectNow('testy-1');
    assert.equal(calls, 2, '...but an explicit single-agent call is not');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ── measurability: the saving has to be visible, and the storm must not move to the log ──

test('a7: the suppression is logged ONCE per failure, not once per tick', async () => {
  const { home } = setupHome();
  try {
    const Reflect = loadReflect(async () => { throw new Error('no parseable JSON'); });
    const { instance, log } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    await instance.reflectNow();
    await instance.reflectNow();
    await instance.reflectNow();
    const skips = log.filter((e) => e.kind === 'condense-skip');
    assert.equal(skips.length, 1, 'one skip line per failure — not one per tick');
    assert.equal(skips[0].reason, 'awaiting-growth');
    assert.equal(skips[0].lastReason, 'summarize-failed', 'it carries WHY the last attempt failed');
    assert.equal(skips[0].needBytes, 4096);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a8: summarize-failed now carries oldBytes — 41% of aborts were previously unmeasurable', async () => {
  const { home } = setupHome();
  try {
    const Reflect = loadReflect(async () => { throw new Error('condense: response contained no parseable JSON'); });
    const { instance, log } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    const abort = log.find((e) => e.kind === 'condense-abort' && e.reason === 'summarize-failed');
    assert.ok(abort, 'the abort was logged');
    assert.equal(typeof abort.oldBytes, 'number', 'summarize-failed must carry oldBytes or no byte-based before/after can see it');
    assert.ok(abort.oldBytes > 0);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ── angela's nits: the two load-bearing judgements nothing was holding ───────

test('a6b: an operator-forced failure DOES then gate the autonomous path (angela nit)', async () => {
  // a6 proved the manual path bypasses the gate; it ended there. recordOutcome runs on the
  // manual path too, deliberately — a forced failure must not re-open the schedule. That
  // half was true by construction (one code path) and pinned by nothing.
  const { home } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const { instance } = reflector(Reflect, home, settings());
    await instance.reflectNow('testy-1');          // manual: bypasses the gate, still records
    assert.equal(calls, 1);
    await instance.reflectNow();                   // autonomous: must now be gated by that record
    assert.equal(calls, 1, 'a forced failure must not re-open the autonomous schedule');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('b3: the PRODUCTION defaults are 4 KB / 6 h — the shipped value, not just the mechanism (angela observation)', () => {
  // b1 pins the mechanism's boundary at a value the test supplies. The value users actually
  // get lives in config.ts DEFAULTS and the index.ts fallback, and was read by no test at
  // all — so 4 KB could silently become 1 KB there with the whole suite green. Same gap
  // class as the one b1 closed, one layer down.
  const cfg = fs.readFileSync(path.join(root, 'src/main/config.ts'), 'utf8');
  const idx = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  // exact strings, not regexes: a regex here has to survive two levels of escaping and a
  // mangled one silently matches nothing, which is the failure mode this whole card is about.
  for (const [file, text, needle, what] of [
    ['config.ts', cfg, 'reflectRetryGrowthBytes: 4_096,', 'the 4 KB default'],
    ['config.ts', cfg, 'reflectRetryCooldownMs: 21_600_000,', 'the 6 h default'],
    ['index.ts', idx, 'retryGrowthBytes: c.reflectRetryGrowthBytes ?? 4_096,', 'the 4 KB fallback'],
    ['index.ts', idx, 'retryCooldownMs: c.reflectRetryCooldownMs ?? 21_600_000', 'the 6 h fallback']
  ]) {
    assert.ok(text.includes(needle), file + ' must still carry ' + what + ': ' + needle);
  }
});

// ── the THRESHOLD VALUE itself, pinned at the byte ───────────────────────────

test('b1: the gate opens at EXACTLY retryGrowthBytes, not before — the 4 KB is pinned, not decorative', async () => {
  // a2 (100 B) and a3 (5,000 B) sit either side of the threshold, so they would both
  // stay green if it silently became 1 KB or 3 KB. The number argued hardest for — 4 KB,
  // from p75/p90 of the measured growth distribution — deserves a pin at the boundary.
  const { home, mem } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const TH = 4096;
    const { instance } = reflector(Reflect, home, settings({ retryGrowthBytes: TH }));

    await instance.reflectNow();
    assert.equal(calls, 1, 'the first attempt happens');

    growExact(mem, TH - 1);
    await instance.reflectNow();
    assert.equal(calls, 1, 'one byte SHORT of the threshold must still be gated');

    // the final byte goes into the existing section body — growExact needs room for a
    // heading, and what is being pinned here is the BYTE COUNT, not another section.
    fs.appendFileSync(mem, 'x');
    await instance.reflectNow();
    assert.equal(calls, 2, 'exactly at the threshold the gate opens');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ── the seam, not the threshold: where this class of change actually leaks ───

test('b2: one agent\'s failure must not gate a DIFFERENT agent', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't655-'));
  try {
    for (const id of ['agent-one', 'agent-two']) {
      const dir = path.join(home, 'hive', 'agents', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'memory.md'), fixture(), 'utf8');
    }
    const seen = [];
    const Reflect = loadReflect(async () => { throw new Error('no parseable JSON'); });
    const log = [];
    const instance = new Reflect.MemoryReflector(
      () => home, () => 'claude', () => ({}), () => settings(), (e) => { log.push(e); if (e.kind === 'condense-abort') seen.push(e.agentId); }
    );
    await instance.reflectNow();
    assert.deepEqual(seen.sort(), ['agent-one', 'agent-two'], 'both agents are attempted on the first pass');
    await instance.reflectNow();
    assert.equal(seen.length, 2, 'and BOTH are then gated — neither re-buys, and neither gates the other');
    const skips = log.filter((e) => e.kind === 'condense-skip').map((e) => e.agentId).sort();
    assert.deepEqual(skips, ['agent-one', 'agent-two'], 'each agent is gated on its OWN record');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('b4: a RESTART re-attempts exactly ONCE per agent, then re-gates (stanley probe P1)', async () => {
  // lastAbort lives on the instance, so a new MemoryReflector has no memory of the failure.
  // I justified that by analogy to t-637's notifier; the analogy is WEAKER here, because a
  // config file can be fixed while the app is down and a memory.md cannot — the extra call
  // mostly re-buys an identical failure. Stanley measured the cost as bounded (one call per
  // agent per restart) and the log carries 36 app-start events, so it is a recurring cost
  // rather than a theoretical one. Pinned so the bound is a property, not a hope.
  const { home } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); });
    const mk = () => new Reflect.MemoryReflector(() => home, () => 'claude', () => ({}), () => settings(), () => {});

    const first = mk();
    await first.reflectNow();
    await first.reflectNow();
    assert.equal(calls, 1, 'within one process, the failure is bought once');

    const afterRestart = mk();                 // a fresh instance = an app restart
    await afterRestart.reflectNow();
    assert.equal(calls, 2, 'a restart re-attempts once — fail-open, by design');
    await afterRestart.reflectNow();
    await afterRestart.reflectNow();
    assert.equal(calls, 2, 'and then re-gates: ONE extra call per restart, never a storm');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ── NEGATIVE CONTROL: prove these tests can fail ─────────────────────────────

test('a9 NEGATIVE CONTROL: with the gate line deleted, the unchanged file IS re-attempted', async () => {
  assert.ok(REAL_SOURCE.includes(GATE_LINE), 'the gate line must exist to be deleted — otherwise this control is vacuous');
  const mutant = REAL_SOURCE.replace(GATE_LINE, '');
  assert.notEqual(mutant, REAL_SOURCE, 'the mutation must actually change the source');

  const { home } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => { calls++; throw new Error('no parseable JSON'); }, mutant);
    const { instance } = reflector(Reflect, home, settings());
    await instance.reflectNow();
    await instance.reflectNow();
    assert.equal(calls, 2, 'without the gate the pre-t-655 behaviour returns: the same failure is re-bought');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
