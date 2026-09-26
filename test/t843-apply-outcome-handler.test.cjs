'use strict';

/**
 * t-843 — the component's outcome handler, driven for real.
 *
 * WHY THIS CARD EXISTS. t-820 moved the mirror decision into a pure function and guarded the
 * component with a source pin: the identifier `state` must not appear in it, so a `return` cannot
 * be slipped in above `valueToApply`. That pin killed three spellings Kelly and Angela threw at it
 * (`outcome.state`, `outcome['state']`, `const { state } = outcome`) — and then Kelly's R3, with
 * its predictions sealed before the run, showed two that walk straight past it:
 *
 *     if (Object.values(outcome).includes('mirrored')) return;
 *     if (JSON.stringify(outcome).includes('"mirrored"')) return;
 *
 * Neither writes the key. They read the VALUE. My comment in t-820 claimed banning the identifier
 * closed the class "because every way of reading a field has to write its name" — that sentence is
 * false, and the two forms above are more natural than the computed key I did declare as the limit.
 *
 * THE LESSON, WHICH IS THE DESIGN OF THIS FILE (Kelly's). Banning a form loses. Banning the word is
 * the same mistake one level up — still an enumeration of OUTPUTS, still beaten by the spelling
 * nobody listed. So this file does not name a single evasion. It exhausts the INPUT space instead:
 * the handler can be handed exactly five outcomes, and for each one this file pins the exact value
 * applied, or that nothing was applied. A `return` inserted anywhere above, written any way at all,
 * changes one of those five answers.
 *
 * `FieldMirrorOutcome` is a union of three states, but two of them carry `persisted: string |
 * undefined`, so the reachable inputs are five, not three. The extra two are not padding: `{ value:
 * undefined }` (nothing is stored, apply the default) and `undefined` (we could not find out, apply
 * nothing) are the distinction the box in `valueToApply` exists to keep, and a handler that
 * unwraps it collapses them.
 *
 * The source pin in t-820 stays where it is. It is a cheap tripwire that fails early and points at
 * the right line; this file is the thing that actually holds the door.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SITE = path.join(ROOT, 'src/renderer/src/components/AiEnginesSettings.tsx');
const MIRROR = path.join(ROOT, 'src/renderer/src/design/providerSettingMirror.ts');

function compile(text, fileName) {
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName, reportDiagnostics: true
  });
  if (out.diagnostics?.length) {
    throw new Error(`does not compile:\n${ts.formatDiagnostics(out.diagnostics, {
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (n) => n, getNewLine: () => '\n'
    })}`);
  }
  const m = new Module(fileName, null);
  m.filename = fileName;
  m.paths = Module._nodeModulePaths(path.dirname(fileName));
  m._compile(out.outputText, fileName);
  return m.exports;
}

/**
 * Lifts the REAL handler out of the component and returns it callable.
 *
 * Nothing here paraphrases the component. If `applyOutcome` stops existing, stops calling
 * `valueToApply`, or stops calling `apply`, the extraction fails by name before any behaviour is
 * measured — a silent truncation would otherwise read exactly like a pass. (I shipped that exact
 * bug in this round's release cut: a non-greedy fence regex cut at a NESTED delimiter and produced
 * a plausible half of what it was asked for.)
 */
function liftHandler(mutate) {
  const original = fs.readFileSync(SITE, 'utf8');
  const src = mutate ? mutate(original) : original;
  assert.ok(!mutate || src !== original, 'the mutation matched nothing — its anchor has moved');

  const START = '  const applyOutcome = (';
  assert.equal(src.split(START).length - 1, 1, 'the handler anchor is not unique any more');
  const from = src.indexOf(START);
  const end = src.indexOf('\n  };\n', from);
  assert.ok(end > from, 'could not find the end of the handler');
  const lifted = src.slice(from, end + 5);

  const open = (lifted.match(/\{/g) || []).length;
  const close = (lifted.match(/\}/g) || []).length;
  assert.equal(open, close, `the lifted handler does not close (${open} { vs ${close} }): the cut ` +
    'landed somewhere other than its end, so everything below would measure a fragment');
  assert.match(lifted, /valueToApply\(/, 'the handler no longer asks valueToApply');
  assert.match(lifted, /\bapply\(/, 'the handler no longer applies anything');

  // The mirror module is compiled from its own real source and INJECTED, rather than imported by
  // path: the component's decision must come from the shipped `valueToApply`, not from a stand-in.
  const mirror = compile(fs.readFileSync(MIRROR, 'utf8'), MIRROR);
  assert.equal(typeof mirror.valueToApply, 'function', 'valueToApply is gone from the mirror');
  assert.equal(typeof mirror.noteAfter, 'function', 'noteAfter is gone from the mirror');

  const source = `
    export function make(setFieldNote: any, t: any, valueToApply: any, noteAfter: any) {
${lifted}
      return applyOutcome;
    }
  `;
  const notes = [];
  const mod = compile(source, path.join(ROOT, 'src/renderer/src/components/__t843_handler.ts'));
  const handler = mod.make(
    (fn) => { notes.push(typeof fn === 'function' ? fn({}) : fn); },
    (key, vars) => `${key}:${vars && vars.cause ? vars.cause : ''}`,
    mirror.valueToApply,
    mirror.noteAfter
  );
  return { handler, notes };
}

/**
 * Drives the real handler with one outcome and reports BOTH of its outputs: what reached `apply`, and
 * what it wrote as the field's note.
 *
 * R1 (Angela). The first version of this file returned only `applied`, and said so in its own header —
 * "I assert nothing about the note" — which turned out to be the hole rather than a caveat. The
 * handler has two outputs and one of them carried another card's fix: she built a mutant that MOVES
 * the note line out of the handler into a dead sibling, keeping its exact spelling, and it survived
 * everything — my five drives (the apply decision is untouched), my four extraction guards (the early
 * close still balances), and t-773's wiring regex, because that regex matches the spelling anywhere in
 * the FILE rather than inside this handler. What ships is her own t-773 finding restored: refused
 * leaves "Not saved", a successful re-save never clears it.
 *
 * Asserting one output of a two-output function is a sample wearing the word "exhaustive". The same
 * five inputs pin both, which is why the fix is six lines and not a new file.
 */
function drive(outcome, mutate) {
  const { handler, notes } = liftHandler(mutate);
  const applied = [];
  handler('opencode', outcome, (value) => { applied.push(value); });
  return { applied, notes: notes.map((m) => (m && typeof m === 'object' ? m.opencode : m)) };
}

// ─── The whole input space, one case at a time ───────────────────────────────

test('mirrored with a value: that exact value is applied', () => {
  const r = drive({ state: 'mirrored', persisted: 'https://local/v1' });
  assert.deepEqual(r.applied, ['https://local/v1']);
  assert.deepEqual(r.notes, [undefined], 'it landed, so any standing warning is now false and must go');
});

test('mirrored with nothing stored: the ABSENCE is applied, not skipped', () => {
  // `{ value: undefined }` is a measurement — "nothing is stored, so the default applies". A
  // handler that treats it as "no answer" leaves the cleared field showing the old value.
  const r = drive({ state: 'mirrored', persisted: undefined });
  assert.deepEqual(r.applied, [undefined]);
  assert.deepEqual(r.notes, [undefined], 'nothing stored is still a landing — the warning goes');
});

test('refused with a value: the STORED value is applied, not what was typed', () => {
  // The whole point of the mirror: a refused save must put back what is really on disk.
  const r = drive({ state: 'refused', persisted: 'https://stored/v1', cause: 'EACCES' });
  assert.deepEqual(r.applied, ['https://stored/v1']);
  assert.deepEqual(r.notes, ['aiEngines.mirror.refused:EACCES'],
    'and it says so, with the cause — a refusal the screen does not mention is the t-773 lie');
});

test('refused with nothing stored: the absence is applied too', () => {
  const r = drive({ state: 'refused', persisted: undefined, cause: 'EACCES' });
  assert.deepEqual(r.applied, [undefined]);
  assert.deepEqual(r.notes, ['aiEngines.mirror.refusedNone:EACCES'],
    'refused with nothing stored is its own sentence, not the one above');
});

test('unknown: nothing is applied at all', () => {
  // The one case where silence is correct — we could not find out what is stored, so the screen
  // must not be rewritten with a guess.
  const r = drive({ state: 'unknown', cause: 'EACCES' });
  assert.deepEqual(r.applied, [], 'we could not find out, so the screen is not rewritten with a guess');
  assert.deepEqual(r.notes, ['aiEngines.mirror.unknown:EACCES'],
    'silence about the VALUE, not about the failure — the note is how the operator learns');
});

test('every reachable outcome is covered, so a return has nowhere to hide', () => {
  // The claim this file rests on: five inputs is the whole space, not a sample. If the union grows
  // a fourth state, or a carrier of `persisted` is added or removed, this count moves and the test
  // above it stops being exhaustive — which is the moment to add the case, not to raise the number.
  // Read the declaration by LINES, not to the first `;` — the members carry their own semicolons
  // inside the braces, so a `indexOf(';')` stops after the first one and reports a union of one.
  // (It did, on the first run of this file.) The declaration ends at the line closing with `};`.
  const lines = fs.readFileSync(MIRROR, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.startsWith('export type FieldMirrorOutcome'));
  assert.ok(at >= 0, 'FieldMirrorOutcome is not declared where this test looks');
  const to = lines.findIndex((l, i) => i >= at && /\};\s*$/.test(l));
  assert.ok(to >= at, 'the union declaration does not terminate');
  const union = lines.slice(at, to + 1).join('\n');
  const states = (union.match(/state: '/g) || []).length;
  const carriers = (union.match(/persisted:/g) || []).length;
  assert.equal(states, 3, 'FieldMirrorOutcome gained or lost a state');
  assert.equal(carriers, 2, 'a state started or stopped carrying `persisted`');
  assert.equal(states + carriers, 5, 'the reachable input space is no longer the five cases above');
});
