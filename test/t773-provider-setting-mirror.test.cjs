'use strict';

/**
 * t-773 phase 3 (pilot) — `AiEnginesSettings`'s two blur-saves.
 *
 * Before: `set…(next)` put the typed value on screen, then
 * `try { await window.cth.updateConfig(...) } catch { /* noop *​/ }` threw the failure away. A
 * refused save left a base URL or a model id showing that was never stored — permanently,
 * silently — and the next agent spawned against the old one.
 *
 * The equivalence standard (order doc §3), per site:
 *   case 1  confirmed        show the new value, no warning
 *   case 2  refused          return to the PERSISTED value and give a reason
 *   case 3  unreadable       claim NEITHER value — explicit unknown
 *
 * Case 2 is why this re-reads: `config:update` is fail-closed, so a failure is a REJECTION, and
 * a rejection carries an Error, not the config.
 *
 * PHASE-2 LESSON APPLIED FROM THE START (Kelly's M12): `unknown` is produced on TWO paths — the
 * re-read throws, and the re-read returns something uninterpretable. The structural promise that
 * an unknown carries no value is pinned on BOTH, not on whichever was written first.
 *
 * `undefined` IS A MEASURED VALUE HERE, unlike phase 2's `'none'`: an empty field is a legal,
 * meaningful state ("no override stored; the built-in default applies"). So `refused` with
 * `persisted: undefined` and `unknown` are different answers and get different sentences.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const MODULE = path.join(ROOT, 'src/renderer/src/design/providerSettingMirror.ts');
const SITE = path.join(ROOT, 'src/renderer/src/components/AiEnginesSettings.tsx');

/**
 * A mutation anchor that must match EXACTLY ONCE.
 *
 * `String.replace(string, …)` silently takes the first hit. This card hit that three times: a
 * mutant changed real text and felled nothing, because the anchor also matched somewhere
 * harmless — here `fieldNoticeKey` and `noteAfter` open with the same line. The text-changed
 * guard cannot see it (the text DID change) and a red COUNT cannot either; only "which tests
 * went red, by name" can, and only after the time is spent. So the anchor proves its own
 * uniqueness instead.
 */
function replaceOnce(text, from, to) {
  const hits = text.split(from).length - 1;
  assert.equal(hits, 1,
    `the mutation anchor matched ${hits} places, not 1 — it cannot control anything:\n${from}`);
  return text.replace(from, to);
}

function load(mutate) {
  const original = fs.readFileSync(MODULE, 'utf8');
  const text = mutate ? mutate(original) : original;
  assert.ok(!mutate || text !== original, 'the mutation matched nothing — its anchor has moved');
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName: MODULE, reportDiagnostics: true
  });
  if (out.diagnostics?.length) {
    throw new Error(`the mutant does not compile:\n${ts.formatDiagnostics(out.diagnostics, {
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (n) => n, getNewLine: () => '\n'
    })}`);
  }
  const m = new Module(MODULE, null);
  m.filename = MODULE;
  m.paths = Module._nodeModulePaths(path.dirname(MODULE));
  m._compile(out.outputText, MODULE);
  return m.exports;
}

/** Records the CALL ORDER, so "did it re-read?" is measured, not inferred from the answer. */
function bridge({ writeFails, config, readFails } = {}) {
  const trace = [];
  return {
    trace,
    deps: {
      configKey: 'providerBaseUrls',
      field: 'opencode',
      write(next) {
        trace.push(['write', next.opencode]);
        return writeFails ? Promise.reject(writeFails) : Promise.resolve(next);
      },
      read() {
        trace.push(['read']);
        if (readFails) throw readFails;
        return Promise.resolve(config);
      }
    }
  };
}

const SEQUENCE = path.join(ROOT, 'src/renderer/src/design/mirrorSequence.ts');
function loadSequence() {
  const out = ts.transpileModule(fs.readFileSync(SEQUENCE, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName: SEQUENCE, reportDiagnostics: true
  });
  if (out.diagnostics?.length) throw new Error('mirrorSequence.ts does not compile');
  const m = new Module(SEQUENCE, null);
  m.filename = SEQUENCE;
  m.paths = Module._nodeModulePaths(path.dirname(SEQUENCE));
  m._compile(out.outputText, SEQUENCE);
  return m.exports;
}

const EACCES = Object.assign(new Error('EACCES: permission denied, open config.json'), { code: 'EACCES' });
const typed = { opencode: 'http://localhost:11434' };

/* ───────────────────────────── case 1 — confirmed ───────────────────────────── */

test('t-773 p3 case 1: a confirmed save reports the new value and says nothing', async () => {
  const { mirrorProviderSetting, fieldNoticeKey } = load();
  const b = bridge({ config: { providerBaseUrls: { opencode: 'old' } } });
  const out = await mirrorProviderSetting(typed, b.deps);
  assert.deepEqual(out, { state: 'mirrored', persisted: 'http://localhost:11434' });
  assert.equal(fieldNoticeKey(out), undefined, 'a save that landed must raise no warning');
  // PARENT-TRACE EQUIVALENCE: the pre-migration code called updateConfig exactly once and never
  // read. The success path must stay trace-identical — a blur that costs two IPC round trips is
  // a different program, not the same one told the truth.
  assert.deepEqual(b.trace, [['write', 'http://localhost:11434']],
    'the success path must not consult the config');
});

/* ────────────── case 2 — refused: go back to what is actually stored ────────── */

test('t-773 p3 case 2: a refused save re-reads and returns the STORED value', async () => {
  const { mirrorProviderSetting, fieldNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, config: { providerBaseUrls: { opencode: 'http://stored:1234' } } });
  const out = await mirrorProviderSetting(typed, b.deps);
  assert.deepEqual(out, { state: 'refused', persisted: 'http://stored:1234', cause: EACCES.message });
  assert.deepEqual(b.trace, [['write', 'http://localhost:11434'], ['read']],
    'the stored value cannot come from the rejection — it has to be re-read');
  assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.refused');
});

test('t-773 p3 case 2: NOTHING stored is a MEASUREMENT, and gets its own sentence', async () => {
  const { mirrorProviderSetting, fieldNoticeKey } = load();
  for (const config of [{ providerBaseUrls: {} }, { providerBaseUrls: { crush: 'x' } }, { autoMode: true }]) {
    const b = bridge({ writeFails: EACCES, config });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.deepEqual(out, { state: 'refused', persisted: undefined, cause: EACCES.message },
      `${JSON.stringify(config)} is a readable config that stores no override`);
    assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.refusedNone',
      '"nothing is stored, the default applies" and "could not read it" send someone elsewhere');
  }
});

/* ───────────────── case 3 — unreadable: claim NEITHER value ─────────────────── */

test('t-773 p3 case 3: the re-read THROWING yields an unknown carrying no value', async () => {
  const { mirrorProviderSetting, fieldNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, readFails: new Error('config.json is unreadable') });
  const out = await mirrorProviderSetting(typed, b.deps);
  assert.equal(out.state, 'unknown');
  assert.equal(out.cause, EACCES.message, "the cause is the WRITE's — that is what failed");
  assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.unknown');
});

test('t-773 p3 case 3: an uninterpretable config is ALSO unknown, and also carries no value', async () => {
  // Kelly's M12 in phase 2 survived because this second path went unpinned. Pinned here first.
  const { mirrorProviderSetting } = load();
  for (const config of [null, undefined, 'not a config', { providerBaseUrls: 'not a map' },
                        { providerBaseUrls: { opencode: 42 } }]) {
    const b = bridge({ writeFails: EACCES, config });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'unknown', `${JSON.stringify(config)} is not a value we may claim`);
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state'],
      `an unknown from ${JSON.stringify(config)} must not carry a value either`);
  }
});

test('t-773 p3: a write that throws SYNCHRONOUSLY is a refusal like any other', async () => {
  const { mirrorProviderSetting } = load();
  const out = await mirrorProviderSetting(typed, {
    configKey: 'providerBaseUrls', field: 'opencode',
    write() { throw new Error('bridge exploded'); },
    read: () => Promise.resolve({ providerBaseUrls: { opencode: 'http://stored:1234' } })
  });
  assert.deepEqual(out, { state: 'refused', persisted: 'http://stored:1234', cause: 'bridge exploded' });
});

/* ───────────────────────── the wiring, at the real site ─────────────────────── */

test('t-773 p3 wiring: neither save swallows its failure any more', () => {
  const src = fs.readFileSync(SITE, 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');   // comments describe the OLD shape on purpose
  assert.ok(!/catch\s*\{\s*\}/.test(code) && !/updateConfig\([^)]*\)\s*;\s*\}\s*catch/.test(code),
    'the swallowed catch is the defect itself');
  assert.match(code, /mirrorProviderSetting\(/, 'both saves go through the mirror');
  assert.equal((code.match(/mirrorProviderSetting\(/g) || []).length, 2,
    'BOTH sites — base URL and default model; migrating one and not the other is the silent half');
});

test('t-773 p3 wiring: a refusal puts the field back AND is repainted AND is spoken', () => {
  const src = fs.readFileSync(SITE, 'utf8');
  // t-820 REWROTE THIS ASSERTION, and the reason is worth keeping. It pinned the exact spelling
  // `if (outcome.state === 'refused') apply(outcome.persisted)`, so it went red when t-820 changed
  // the SHAPE of the same decision while keeping its meaning — a source assertion measures
  // spelling, not behaviour, and that is its standing weakness. What case 2 needs is that a
  // refusal returns the field to the stored value; what t-820 added is that the SUCCESS path does
  // too. Both now fall out of one rule, which is what gets pinned:
  //   unknown carries no value, so it applies nothing; every other outcome applies what it measured.
  // t-820 S3: this pinned a SPELLING, and Kelly put the bug back by inserting a return ABOVE the
  // line it matched — 111/111 green. The decision lives in `valueToApply` now and is tested by
  // BEHAVIOUR in t820; what belongs here is that the site delegates and keeps no state logic.
  assert.match(src, /const toApply = valueToApply\(outcome\);\s*\n\s*if \(toApply\) apply\(toApply\.value\);/,
    'case 1 and case 2 both apply what was measured; unknown applies nothing');
  // The inputs WERE uncontrolled (`defaultValue`), which is what made "put the field back"
  // something this component had to arrange — and every arrangement left a half nobody pinned
  // (Kelly's S7, S9, S10). They are controlled now, so the premise itself is gone.
  // S7/S9/S10 (three rounds of Kelly's mutants, the same property each time one line further
  // up): a revision counter, then a key derived from the value, then the optimistic write that
  // made the key change. Every one of those left TWO writes that had to agree by hand. The
  // inputs are CONTROLLED now, so putting the field back is React's rule rather than something
  // this component arranges — and none of those three mechanisms exists to be deleted.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const gone of ['fieldRevision', 'defaultValue', 'key={`base:', 'key={`model:']) {
    assert.ok(!code.includes(gone), `${gone} is a mechanism this no longer needs — and cannot forget`);
  }
  assert.match(code, /value=\{baseUrls\[c\.id\] \?\? ''\}[\s\S]{0,160}onChange=/,
    'the base-URL box renders the state, so a restored value is on screen by construction');
  assert.match(code, /value=\{models\[c\.id\] \?\? ''\}[\s\S]{0,160}onChange=/,
    'and so does the default-model box — S9 survived because only the first was ever pinned');
  assert.match(src, /setFieldNote\(/, 'and the reason has to be said');
  assert.match(src, /data-ai-engine-note=\{c\.id\}[\s\S]{0,120}role="alert"/,
    'in a live region, not a colour change');
});

/* ───────── Angela's phase-3 first-pass: R1 (stale note), R2 (race), R3 (trim) ──── */

test('t-773 p3 R1: the SEQUENCE refused -> mirrored leaves no warning behind', () => {
  // Angela's R1, as the sequence that produced it rather than a shape a regex looks for: the
  // note had one writer and no eraser, so a refusal followed by a successful re-save left
  // "Not saved" beside a value that WAS on disk until the view unmounted.
  const { noteAfter } = load();
  const say = (key, cause) => `${key}|${cause}`;

  let note = noteAfter({ state: 'refused', persisted: 'http://stored:1234', cause: 'EACCES' }, undefined, say);
  assert.equal(note, 'aiEngines.mirror.refused|EACCES', 'the refusal speaks');

  note = noteAfter({ state: 'mirrored', persisted: 'http://localhost:11434' }, note, say);
  assert.equal(note, undefined,
    'and the save that fixes it must ERASE the warning, not leave it beside a stored value');
});

test('t-773 p3 R1: a landed save with nothing to erase stays silent', () => {
  const { noteAfter } = load();
  assert.equal(noteAfter({ state: 'mirrored', persisted: 'x' }, undefined, () => 'NOPE'), undefined,
    'the ordinary path must not invent a message');
});

test('t-773 p3 R1: an unknown replaces a previous warning rather than stacking on it', () => {
  const { noteAfter } = load();
  const say = (key, cause) => `${key}|${cause}`;
  const first = noteAfter({ state: 'refused', persisted: undefined, cause: 'EACCES' }, undefined, say);
  const second = noteAfter({ state: 'unknown', cause: 'EIO' }, first, say);
  assert.equal(second, 'aiEngines.mirror.unknown|EIO', 'the newest reason is the one shown');
});

test('t-773 p3 R1 REMOVAL-RED: without the erase, the stale warning survives the fix', () => {
  // By NAME: only the sequence test may fall. A mutant that felled the neighbours too would be
  // telling us nothing about WHICH property is pinned.
  const red = [];
  const { noteAfter } = load((text) => replaceOnce(text,
    "  // It landed: whatever the warning said is now false, so it goes — whether or not one was there.\n"
    + "  if (outcome.state === 'mirrored') return undefined;",
    "  if (outcome.state === 'mirrored') return current;"));
  const say = (key, cause) => `${key}|${cause}`;
  const check = (label, fn) => { try { fn(); } catch { red.push(label); } };

  check('r1-sequence', () => {
    const n1 = noteAfter({ state: 'refused', persisted: 'v', cause: 'EACCES' }, undefined, say);
    assert.equal(noteAfter({ state: 'mirrored', persisted: 'w' }, n1, say), undefined);
  });
  check('r1-silent', () => {
    assert.equal(noteAfter({ state: 'mirrored', persisted: 'x' }, undefined, say), undefined);
  });
  check('r1-replace', () => {
    const n1 = noteAfter({ state: 'refused', persisted: undefined, cause: 'EACCES' }, undefined, say);
    assert.equal(noteAfter({ state: 'unknown', cause: 'EIO' }, n1, say), 'aiEngines.mirror.unknown|EIO');
  });
  assert.deepEqual(red.sort(), ['r1-sequence'],
    'exactly the sequence that carried the defect, and no neighbour');
});

test('t-773 p3 R1 wiring: the site routes its note through that decision', () => {
  const src = fs.readFileSync(SITE, 'utf8');
  assert.match(src, /setFieldNote\(\(n\) => \(\{ \.\.\.n, \[id\]: noteAfter\(outcome, n\[id\]/,
    'the component must not re-derive the rule it is supposed to be using');
});

test('t-773 p3 R2: each field gets its OWN sequence, and a superseded answer is dropped', () => {
  // Angela measured the path this closes, and it is worse than phase 2's: the loser carries a
  // VALUE. A slow refused write re-reads the pre-edit value and puts it back on screen after a
  // later write already stored the new one — screen and disk disagreeing, silently.
  const { createMirrorSequence } = loadSequence();
  const a = createMirrorSequence();
  const first = a.issue(), second = a.issue();
  assert.equal(a.accepts(second), true);
  assert.equal(a.accepts(first), false, 'the superseded answer must not repaint the field');

  const src = fs.readFileSync(SITE, 'utf8');
  assert.match(src, /from '@\/design\/mirrorSequence'/, 'reused, not re-derived');
  assert.match(src, /const ticket = sequenceFor\(`providerBaseUrls:\$\{id\}`\)\.issue\(\)/);
  assert.match(src, /const ticket = sequenceFor\(`providerDefaultModels:\$\{id\}`\)\.issue\(\)/);
  assert.equal((src.match(/\.accepts\(ticket\)\) return;/g) || []).length, 2,
    'BOTH saves must be gated; gating one is the silent half');
  assert.match(src, /useRef\(new Map</, 'held in a ref, or a re-render hands out a fresh counter');
  // PER FIELD, not per component: two different engines saving at once must not cancel each other.
  assert.match(src, /sequenceFor\(`providerBaseUrls:\$\{id\}`\)/,
    'the key carries the provider, so opencode and crush hold separate sequences');
});

test('t-773 p3 R2: separate keys do not cancel each other', () => {
  const { createMirrorSequence } = loadSequence();
  const opencode = createMirrorSequence(), crush = createMirrorSequence();
  const o = opencode.issue();
  crush.issue(); crush.issue();
  assert.equal(opencode.accepts(o), true,
    "one engine's second save must not invalidate another engine's first");
});

test("t-773 p3 R3: the site still deletes the key on an empty field rather than storing ''", () => {
  // Angela's R3: `value.trim() || undefined` was unpinned, and dropping it stores '' instead of
  // removing the override — which would make the `refusedNone` sentence a lie, since it says the
  // built-in default applies.
  const src = fs.readFileSync(SITE, 'utf8');
  assert.equal((src.match(/\[id\]: value\.trim\(\) \|\| undefined/g) || []).length, 2,
    "both saves must normalise an empty field to `undefined`, or 'nothing is stored' is not true");
});

/* ─── R4 (Angela, verification round): the interleaving, end to end, real modules ── */

/**
 * Angela reproduced this against the shipped modules and the site's wiring verbatim, and it is
 * the defect this card removes wearing the fix's clothes: screen and disk disagreeing, silently.
 *
 *   A(v1) hangs -> the user retypes -> B(v2) is issued -> A is refused, and its RE-READ runs
 *   before B lands, so it reads the pre-edit value -> A settles FIRST -> the old value is painted
 *   back -> B lands `mirrored`, which only clears the note and never re-asserts a value.
 *
 * So it is driven here the same way: the real `createMirrorSequence`, the real
 * `mirrorProviderSetting`, and a stand-in for `applyOutcome` that mirrors the component line for
 * line. A unit test of the guard alone would not have caught it — the bug lives in the ORDER two
 * of them settle in, which only shows when they are run together.
 *
 * WHY `screen` IS JUST A VARIABLE, and why that is now honest. It was not before: while the
 * inputs were uncontrolled, the component needed a counter (S7/S9) and then an optimistic write
 * (S10) to get a restored value onto the screen, and this driver modelled NONE of that — which
 * is precisely why Kelly's mutants against those mechanisms survived every test in this file. A
 * stand-in that skips the step the bug lives in cannot find the bug. With the boxes controlled,
 * `screen = state` is the actual rendering rule, so the stand-in is faithful rather than
 * convenient.
 */
async function driveInterleaved({ strictOrder = true } = {}) {
  const { mirrorProviderSetting, noteAfter } = load();
  const { createMirrorSequence } = loadSequence();

  let disk = 'old';
  const screen = { value: 'old' };
  let note;
  const seq = createMirrorSequence();

  // Hand-held gates, so the ORDER is the subject of the test rather than a timing accident.
  let releaseA;
  const aWrite = new Promise((_, reject) => { releaseA = () => reject(EACCES); });
  let releaseB;
  const bLanded = new Promise((resolve) => { releaseB = () => { disk = 'v2'; resolve(); }; });

  const save = (value, deps) => {
    const ticket = seq.issue();
    return mirrorProviderSetting({ opencode: value }, deps).then((outcome) => {
      if (strictOrder && !seq.accepts(ticket)) return;          // the guard under test
      note = noteAfter(outcome, note, (k, cause) => `${k}|${cause}`);
      if (outcome.state === 'mirrored') return;
      if (outcome.state === 'refused') screen.value = outcome.persisted;
    });
  };

  const a = save('v1', {
    configKey: 'providerBaseUrls', field: 'opencode',
    write: () => aWrite,
    read: () => Promise.resolve({ providerBaseUrls: { opencode: disk } })   // still 'old'
  });
  screen.value = 'v2';                                     // the user retypes; blur fires
  const b = save('v2', {
    configKey: 'providerBaseUrls', field: 'opencode',
    write: () => bLanded, read: () => Promise.resolve({ providerBaseUrls: { opencode: disk } })
  });

  releaseA();                                              // A is refused and re-reads FIRST
  await a;
  releaseB();
  await b;
  return { screen: screen.value, disk, note };
}

test('t-773 p3 R4: a refusal that comes back BEFORE the newer write cannot repaint the field', async () => {
  const out = await driveInterleaved();
  assert.equal(out.disk, 'v2', 'the newer value is what was stored');
  assert.equal(out.screen, 'v2',
    'and the screen must still show it — repainting the pre-edit value here is the whole defect');
  assert.equal(out.note, undefined, 'a save that landed leaves no warning behind (R1)');
});

test('t-773 p3 R4 REMOVAL-RED: without the guard, screen and disk disagree in silence', async () => {
  // Exactly Angela's measurement: accepts(A)=true, accepts(B)=true, screen=old, disk=v2, no note.
  const out = await driveInterleaved({ strictOrder: false });
  assert.equal(out.disk, 'v2');
  assert.equal(out.screen, 'old', 'the stale refusal paints the pre-edit value back');
  assert.equal(out.note, undefined,
    'and nothing says so, because the later mirrored outcome erased the warning — ' +
    'screen and disk disagreeing with no warning is this card\'s own defect, reintroduced by its fix');
});

/* ───────────────────────────── removal-red controls ─────────────────────────── */

async function redsUnder(mutate) {
  const { mirrorProviderSetting, fieldNoticeKey } = load(mutate);
  const red = [];
  const check = async (label, fn) => { try { await fn(); } catch { red.push(label); } };

  await check('case1', async () => {
    const b = bridge({ config: { providerBaseUrls: { opencode: 'old' } } });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.deepEqual(out, { state: 'mirrored', persisted: 'http://localhost:11434' });
    assert.deepEqual(b.trace, [['write', 'http://localhost:11434']]);
  });
  await check('case2-value', async () => {
    const b = bridge({ writeFails: EACCES, config: { providerBaseUrls: { opencode: 'http://stored:1234' } } });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'refused');
    assert.equal(out.persisted, 'http://stored:1234');
    assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.refused');
  });
  // "nothing is stored" is reached by TWO paths and they are NOT the same line: the map exists
  // and this provider has no entry, or the map is absent entirely. Phase 2's M12 was exactly this
  // shape — one promise, two paths, one of them unpinned — so both get a case here.
  await check('case2-none-field', async () => {
    const b = bridge({ writeFails: EACCES, config: { providerBaseUrls: {} } });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'refused');
    assert.equal(out.persisted, undefined);
    assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.refusedNone');
  });
  await check('case2-none-map', async () => {
    const b = bridge({ writeFails: EACCES, config: { autoMode: true } });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'refused');
    assert.equal(out.persisted, undefined);
    assert.equal(fieldNoticeKey(out), 'aiEngines.mirror.refusedNone');
  });
  await check('case3-throws', async () => {
    const b = bridge({ writeFails: EACCES, readFails: new Error('unreadable') });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'unknown');
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  });
  await check('case3-uninterpretable', async () => {
    const b = bridge({ writeFails: EACCES, config: { providerBaseUrls: 'not a map' } });
    const out = await mirrorProviderSetting(typed, b.deps);
    assert.equal(out.state, 'unknown');
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  });
  return red.sort();
}

test('t-773 p3 REMOVAL-RED: deleting the re-read fells the two case-2s ONLY', async () => {
  const reds = await redsUnder((text) => text.replace(
    `  try {
    const found = persistedIn(await deps.read(), deps.configKey, deps.field);
    if (!found.known) return { state: 'unknown', cause };
    return { state: 'refused', persisted: found.value, cause };
  } catch {
    return { state: 'unknown', cause };
  }
}`,
    `  return { state: 'unknown', cause };
}`));
  assert.deepEqual(reds, ['case2-none-field', 'case2-none-map', 'case2-value'],
    'cases 1 and 3 must stay green — only the answers that need the re-read may fall');
});

test('t-773 p3 REMOVAL-RED: collapsing "nothing stored" into unknown is caught on BOTH its paths', async () => {
  // Written as two mutants, not one, because they are two lines. The first draft of this test
  // mutated the map-absent line and expected the field-absent case to fall; it fell nothing, and
  // the anchor guard did not save me there — only asserting WHICH tests go red did.
  const mapAbsent = await redsUnder((text) => replaceOnce(text,
    "  if (map === undefined || map === null) return { known: true, value: undefined };",
    "  if (map === undefined || map === null) return { known: false };"));
  assert.deepEqual(mapAbsent, ['case2-none-map'], 'a config storing no overrides at all');

  const fieldAbsent = await redsUnder((text) => replaceOnce(text,
    "  if (v === undefined || v === null) return { known: true, value: undefined };",
    "  if (v === undefined || v === null) return { known: false };"));
  assert.deepEqual(fieldAbsent, ['case2-none-field'], 'a map that simply has no entry for this engine');
});

test('t-773 p3 REMOVAL-RED: an unknown smuggling a value is caught on BOTH paths', async () => {
  const onThrowPath = await redsUnder((text) => replaceOnce(text,
    "    return { state: 'unknown', cause };\n  }\n}",
    "    return { state: 'unknown', cause, persisted: undefined } as FieldMirrorOutcome;\n  }\n}"));
  assert.deepEqual(onThrowPath, ['case3-throws'], 'the THROWS path is pinned');
  const onUninterpretable = await redsUnder((text) => replaceOnce(text,
    "    if (!found.known) return { state: 'unknown', cause };",
    "    if (!found.known) return { state: 'unknown', cause, persisted: undefined } as FieldMirrorOutcome;"));
  assert.deepEqual(onUninterpretable, ['case3-uninterpretable'],
    'and so is the uninterpretable one — the path phase 2 left open until Kelly found it');
});

test('t-773 p3 REMOVAL-RED: a success that pays for a re-read fells case 1 ONLY', async () => {
  const reds = await redsUnder((text) => replaceOnce(text,
    "    await deps.write(next);\n    return { state: 'mirrored', persisted: next[deps.field] };",
    "    await deps.write(next);\n    await deps.read();\n    return { state: 'mirrored', persisted: next[deps.field] };"));
  assert.deepEqual(reds, ['case1']);
});

test('t-773 p3 REMOVAL-RED: the OLD swallowing catch, restored at the site, is caught', () => {
  // god's required mutant: put `catch { /* noop */ }` back and confirm the wiring test fails.
  const src = fs.readFileSync(SITE, 'utf8')
    .replace(/const outcome = await mirrorProviderSetting\([\s\S]*?\n    \}\);/,
      'try { await window.cth.updateConfig({ providerBaseUrls: next }); } catch {}');
  assert.ok(!/mirrorProviderSetting\([\s\S]*?configKey: 'providerBaseUrls'/.test(src),
    'the mutant must actually remove the mirror from the base-URL save, or it controls nothing');
  assert.ok(/catch\s*\{\s*\}/.test(src), 'and it must reintroduce the swallow');
  assert.notEqual((src.match(/mirrorProviderSetting\(/g) || []).length, 2,
    'so the wiring test that counts BOTH migrated saves now fails');
});

/* ─────────── S7 / S9 (Kelly's mutant run): the field must actually REPAINT ─────── */

test('t-773 p3 S7/S9/S10 REMOVAL-RED: an uncontrolled box cannot show a restored value', () => {
  // Kelly\'s three survivors all needed the component to ARRANGE the repaint. Going back to an
  // uncontrolled box is the one mutation that reopens all three at once, so it is the control
  // that replaces her S7, S9, S10a and S10b — whose own targets no longer exist.
  const src = fs.readFileSync(SITE, 'utf8');
  for (const state of ['baseUrls', 'models']) {
    const live = new RegExp('value=\\{' + state + '\\[c\\.id\\] \\?\\? \'\''); 
    assert.match(src, live, `${state} must be bound to its box to begin with`);
    const mutant = src.replace(live, 'defaultValue={' + state + "[c.id] ?? ''");
    assert.notEqual(mutant, src, `the ${state} mutant must change something`);
    assert.ok(!live.test(mutant) && /defaultValue=/.test(mutant),
      `and making ${state} uncontrolled must break the pin above — otherwise the repaint is ` +
      'arranged again and the next mutant finds the half nobody pinned');
  }
});

test('t-773 p3 S10: a save writes NORMALISED values, not whatever is being typed elsewhere', () => {
  // Dropping the optimistic write means the state now holds in-progress text. A save writes the
  // WHOLE map, so trusting "the other fields blurred first" would be an ordering assumption —
  // the kind R4 already punished. `normalised` removes it instead of relying on it.
  const src = fs.readFileSync(SITE, 'utf8');
  assert.equal((src.match(/\.\.\.normalised\(/g) || []).length, 2,
    'both saves must normalise the map they write, not just their own field');
  // Comments stripped: the doc above the handlers NAMES the optimistic write it removed, and an
  // assertion that cannot tell an explanation from the thing it explains is not a guard. This
  // exact mistake already failed once in this file, on the fieldRevision pin.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/setBaseUrls\(next\)|setModels\(next\)/.test(code),
    'and the optimistic write is gone — S10a and S10b have no target left');
});

/* ───────────────────────── the copy, in every locale ────────────────────────── */

test('t-773 p3: every outcome has a sentence in every locale, carrying the cause', () => {
  const dir = path.join(ROOT, 'src/renderer/src/i18n/locales');
  const locales = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(locales.length >= 4, 'the four shipped locales');
  const { fieldNoticeKey } = load();
  const keys = [
    fieldNoticeKey({ state: 'refused', persisted: 'x', cause: 'c' }),
    fieldNoticeKey({ state: 'refused', persisted: undefined, cause: 'c' }),
    fieldNoticeKey({ state: 'unknown', cause: 'c' })
  ];
  assert.equal(new Set(keys).size, 3, 'three outcomes, three distinct sentences');
  for (const f of locales) {
    const json = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), json);
      assert.equal(typeof v, 'string', `${f} is missing ${k}`);
      assert.ok(v.includes('{{cause}}'), `${f}'s ${k} must carry the cause`);
    }
  }
});
