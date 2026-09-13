'use strict';

/**
 * t-584 (Kelly's note on t-583 S2): reflect.ts's condense reads memory.md, backs it up,
 * calls Haiku (seconds), then rewrites the file from that ONE snapshot without re-checking
 * it — so an agent's own append landing DURING the Haiku call is in neither the backup nor
 * the rewritten file: silently lost. Fixed by re-reading the file right before the swap and
 * carrying a plain append over; anything else (a real edit, not a pure append) aborts with
 * the original file untouched.
 *
 * `./hiddenClaude` (the only non-node-builtin import) is stubbed so each test controls
 * exactly when the "Haiku call" resolves relative to a simulated concurrent write on the
 * real memory.md file — no real `claude` process, no network. node:fs/node:path are the
 * real modules throughout, against a real temp directory, so the race is exercised through
 * real file I/O. Each test loads its OWN copy of reflect.ts (via `loadReflect`) bound to its
 * own `runHiddenClaude` stub, since the module captures that import once at load time.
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

/** Load reflect.ts from `source` (the real file unless a control hands in a mutant),
 *  with `./hiddenClaude` stubbed by `runHiddenClaude`. Each call is an independent module
 *  instance (its own closure over `runHiddenClaude`), so tests never interfere. */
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

const SETTINGS = { enabled: true, intervalMs: 999_999, byteTriggerPct: 100, sectionTrigger: 100, recentKeep: 1, minBytes: 0 };

function reflector(Reflect, home, log = []) {
  return { instance: new Reflect.MemoryReflector(() => home, () => 'claude', () => ({}), () => SETTINGS, (e) => log.push(e)), log };
}

/** A small, realistic memory.md: 1 pinned fact, an existing condensed summary, and 3
 *  `## ` sections — with recentKeep=1, sections A and B evict, C is kept verbatim. */
function fixture() {
  return [
    '# Memory — Testy (testy-1)',
    '',
    '_Append durable facts, decisions, and context below._',
    '',
    '## 📌 Durable facts (pinned — never condensed)',
    '',
    'A pinned fact that must survive every condense.',
    '',
    '## 🗜 Condensed history',
    '',
    'The old condensed summary.',
    '',
    '## Recent',
    '',
    '## Section A',
    'content A',
    '',
    '## Section B',
    'content B',
    '',
    '## Section C',
    'content C',
    ''
  ].join('\n');
}

function setupHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't584-'));
  const dir = path.join(home, 'hive', 'agents', 'testy-1');
  fs.mkdirSync(dir, { recursive: true });
  const mem = path.join(dir, 'memory.md');
  fs.writeFileSync(mem, fixture(), 'utf8');
  return { home, mem };
}

const NEW_SUMMARY = 'THE NEW CONDENSED SUMMARY';
const okResult = () => ({ ok: true, text: JSON.stringify({ condensed: NEW_SUMMARY, hoist: [] }) });

test('a plain append during the Haiku call is carried over into the condensed file, not lost', async () => {
  const { home, mem } = setupHome();
  try {
    let calls = 0;
    const Reflect = loadReflect(async () => {
      calls++;
      // Simulate: mid-flight, some other process appends a new section to memory.md —
      // exactly the hive's own "append what you learned" convention, landing while the
      // snapshot this call is summarizing is already in flight.
      const current = fs.readFileSync(mem, 'utf8');
      fs.writeFileSync(mem, current + '\n## Section D (appended mid-flight)\nunique-marker-xyz\n');
      return okResult();
    });
    const { instance, log } = reflector(Reflect, home);
    const results = await instance.reflectNow('testy-1');
    assert.equal(calls, 1);
    assert.equal(results.length, 1);
    assert.equal(results[0].condensed, true, `expected condensed, got: ${JSON.stringify(results[0])}`);

    const final = fs.readFileSync(mem, 'utf8');
    assert.match(final, /unique-marker-xyz/, 'the mid-flight append must survive');
    assert.match(final, new RegExp(NEW_SUMMARY), 'the real condense must also have happened');
    assert.match(final, /content C/, 'the kept newest section must still be there');
    assert.doesNotMatch(final, /content A/, 'the evicted section must be gone (it was really condensed)');

    // The final file must still PARSE as a valid 3-region memory.md, with the carried-over
    // append as its own trailing recent section.
    const reparsed = Reflect.parseMemory(final);
    assert.ok(reparsed.pinned && reparsed.pinned.includes('A pinned fact'), 'pinned survives');
    assert.equal(reparsed.condensed, NEW_SUMMARY);
    assert.deepEqual(reparsed.recent.map((s) => s.heading.trim()), ['## Section C', '## Section D (appended mid-flight)']);

    const logged = log.find((e) => e.kind === 'condense');
    assert.ok(logged, 'a condense log line was written');
    assert.ok(logged.appendCarriedBytes > 0, 'the carried-over append is surfaced in the log');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('no concurrent append: condenses exactly as before (no regression from the fix)', async () => {
  const { home, mem } = setupHome();
  try {
    const Reflect = loadReflect(async () => okResult());
    const { instance, log } = reflector(Reflect, home);
    const results = await instance.reflectNow('testy-1');
    assert.equal(results[0].condensed, true);
    const final = fs.readFileSync(mem, 'utf8');
    assert.match(final, new RegExp(NEW_SUMMARY));
    assert.match(final, /content C/);
    assert.doesNotMatch(final, /content A|content B/);
    const logged = log.find((e) => e.kind === 'condense');
    assert.ok(logged && !('appendCarriedBytes' in logged), 'no append happened, nothing to report carrying');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a genuine mid-flight EDIT (not a pure append) aborts cleanly — original file untouched', async () => {
  const { home, mem } = setupHome();
  const before = fs.readFileSync(mem, 'utf8');
  try {
    const Reflect = loadReflect(async () => {
      // Not a pure append: the EXISTING "content A" line is rewritten in place.
      const current = fs.readFileSync(mem, 'utf8');
      fs.writeFileSync(mem, current.replace('content A', 'content A EDITED'));
      return okResult();
    });
    const { instance, log } = reflector(Reflect, home);
    const results = await instance.reflectNow('testy-1');
    assert.equal(results[0].condensed, false);
    assert.equal(results[0].reason, 'concurrent-edit');
    const after = fs.readFileSync(mem, 'utf8');
    assert.equal(after, before.replace('content A', 'content A EDITED'), 'the file keeps exactly the concurrent edit, untouched by condense');
    assert.ok(log.some((e) => e.kind === 'condense-abort' && e.reason === 'concurrent-edit'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('reconcileAppend: unit cases', () => {
  const Reflect = loadReflect(async () => okResult());
  assert.deepEqual(Reflect.reconcileAppend('same', 'same'), { ok: true, tail: '' });
  assert.deepEqual(Reflect.reconcileAppend('base+more', 'base+'), { ok: true, tail: 'more' });
  assert.deepEqual(Reflect.reconcileAppend('bas', 'base'), { ok: false }); // shrank
  assert.deepEqual(Reflect.reconcileAppend('xase+more', 'base+'), { ok: false }); // edited, not a pure prefix
  assert.deepEqual(Reflect.reconcileAppend('base+', 'base+'), { ok: true, tail: '' }); // identical, unchanged
});

// ── CONTROL: reverting the fix must turn the first test's claim red ──────────────────────
const PRE_FIX_BLOCK = [
  "    // 5) ATOMIC SWAP — write a temp sibling, fsync, rename over the original.",
  "    try {",
  "      atomicWrite(mem, rebuilt);",
  "    } catch (e) {",
  "      this.logAbort(id, 'swap-failed', String(e), { oldBytes, newBytes });",
  "      return { id, condensed: false, reason: 'swap-failed', oldBytes, newBytes };",
  "    }",
  "",
  "    try {",
  "      this.appendLog({",
  "        kind: 'condense', agentId: id, oldBytes, newBytes,",
  "        evicted: evict.length, kept: keep.length, hoisted: summary.hoist.length, backup",
  "      });",
  "    } catch { /* logging is best-effort */ }",
  "    // The miner re-indexes within its next cycle — mtime changed, no extra wiring.",
  "    return { id, condensed: true, reason: 'condensed', oldBytes, newBytes };",
  "  }"
].join('\n');

test('CONTROL: with the RE-CHECK step removed (pre-t584 behaviour), the mid-flight append is lost', async () => {
  const anchor = /\n {4}\/\/ 5\) RE-CHECK right before the swap[\s\S]*?\n {2}\}\n\n {2}private logAbort/;
  const m = REAL_SOURCE.match(anchor);
  assert.ok(m, 'control anchor must exist in the real source');
  const mutated = REAL_SOURCE.replace(anchor, `\n${PRE_FIX_BLOCK}\n\n  private logAbort`);
  assert.notEqual(mutated, REAL_SOURCE, 'the mutation must actually change something');
  assert.doesNotMatch(mutated, /reconcileAppend\(onDisk, text\)/, 'the re-check call must really be gone from the mutant');

  const { home, mem } = setupHome();
  try {
    const Reflect = loadReflect(async () => {
      const current = fs.readFileSync(mem, 'utf8');
      fs.writeFileSync(mem, current + '\n## Section D (appended mid-flight)\nunique-marker-xyz\n');
      return okResult();
    }, mutated);
    const { instance } = reflector(Reflect, home);
    const results = await instance.reflectNow('testy-1');
    assert.equal(results[0].condensed, true, 'the old code still "succeeds" — it just silently drops the append');
    const final = fs.readFileSync(mem, 'utf8');
    assert.doesNotMatch(final, /unique-marker-xyz/, 'pre-fix behaviour: the mid-flight append is gone — this is the bug t-584 fixes');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
