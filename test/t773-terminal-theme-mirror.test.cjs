'use strict';

/**
 * t-773 phase 2 (pilot) — the `terminalTheme` mirror, site by site.
 *
 * The migration: `App.tsx`'s title-bar theme toggle and `FullscreenTerminal.tsx`'s
 * focus-mode theme toggle both did
 *
 *     void window.cth.updateConfig({ terminalTheme: next });
 *
 * so a write that was REFUSED looked exactly like one that landed, and the next agent
 * came up in the old palette with nothing said.
 *
 * ─── The equivalence standard this file discharges (order doc §3) ───────────────────
 *
 *   case 1  confirmed write      show the new value, no warning
 *   case 2  refused, carrying    return to the PERSISTED value and give a reason
 *   case 3  lost / unreadable    claim NEITHER value — explicit unknown
 *
 * Case 2 is why this card chose re-reading over a reply envelope: `config:update` is
 * fail-closed for the write, so a failure arrives as a REJECTION, and a rejection carries
 * an `Error`, not the config. What IS persisted has to be asked for. Every case-2 test
 * below therefore asserts the re-read happened, not merely that the outcome looks right.
 *
 * Of case 3, `unreadable` is the reachable half and is tested. A genuinely LOST call is
 * not reachable on this channel — `ipcRenderer.invoke` rejects when the handler throws or
 * the channel is unregistered, and hangs only if the main process is gone — so no timeout
 * is invented to simulate one.
 *
 * ─── The "old-tests-only" control (§3) is VACUOUS here, and that is the finding ─────
 *
 * The control exists to prove a migration did not delete old coverage and paper over it
 * with new coverage. Measured before writing this file: no test in `test/` exercised
 * either toggle's write. The bare `void` had ZERO tests — which is how a rejection went
 * nowhere for this long. There is no old coverage to preserve, so the control is recorded
 * as unrunnable rather than reported as passed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const MODULE = path.join(ROOT, 'src/renderer/src/design/terminalThemeMirror.ts');
const APP = path.join(ROOT, 'src/renderer/src/App.tsx');
const FULLSCREEN = path.join(ROOT, 'src/renderer/src/components/FullscreenTerminal.tsx');

/** Load the mirror module, optionally through a source mutation. A mutant that does not
 *  compile is a broken test, not a control, so diagnostics are fatal. */
function load(mutate) {
  const original = fs.readFileSync(MODULE, 'utf8');
  const text = mutate ? mutate(original) : original;
  // A mutation whose pattern no longer matches leaves the module INTACT, and an intact
  // module passes every case — which reads as "the mutant was survived" when in fact
  // nothing was mutated. The anchor has to be asserted, not assumed.
  assert.ok(!mutate || text !== original, 'the mutation matched nothing — its anchor has moved');
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      strict: true, esModuleInterop: true
    },
    fileName: MODULE,
    reportDiagnostics: true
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

/** The sequence guard moved to its own module in phase 3 (Angela's R2), so N2's tests and its
 *  mutant load it from there. Same loader, different file. */
const SEQUENCE = path.join(ROOT, 'src/renderer/src/design/mirrorSequence.ts');
function loadSequence(mutate) {
  const original = fs.readFileSync(SEQUENCE, 'utf8');
  const text = mutate ? mutate(original) : original;
  assert.ok(!mutate || text !== original, 'the mutation matched nothing — its anchor has moved');
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName: SEQUENCE, reportDiagnostics: true
  });
  if (out.diagnostics?.length) throw new Error('the mutant does not compile');
  const m = new Module(SEQUENCE, null);
  m.filename = SEQUENCE;
  m.paths = Module._nodeModulePaths(path.dirname(SEQUENCE));
  m._compile(out.outputText, SEQUENCE);
  return m.exports;
}

/** A config bridge that records the CALL ORDER, so "did it re-read?" is measured rather
 *  than inferred from the answer's shape. */
function bridge({ writeFails, config, readFails } = {}) {
  const trace = [];
  return {
    trace,
    deps: {
      write(patch) {
        trace.push(['write', patch.terminalTheme]);
        if (writeFails) return Promise.reject(writeFails);
        return Promise.resolve({ terminalTheme: patch.terminalTheme });
      },
      read() {
        trace.push(['read']);
        if (readFails) throw readFails;
        return Promise.resolve(config);
      }
    }
  };
}

const EACCES = Object.assign(new Error('EACCES: permission denied, open config.json'), { code: 'EACCES' });

/* ─────────────────────────── case 1 — confirmed write ─────────────────────────── */

test('t-773 case 1: a confirmed mirror reports the new value and says nothing else', async () => {
  const { mirrorTerminalTheme, mirrorNoticeKey } = load();
  const b = bridge({ config: { terminalTheme: 'light' } });
  const out = await mirrorTerminalTheme('dark', b.deps);
  assert.deepEqual(out, { state: 'mirrored', persisted: 'dark' });
  assert.equal(mirrorNoticeKey(out), undefined, 'a landed write must raise no warning');
  // PARENT-TRACE EQUIVALENCE (§3, Ryan's control): the pre-migration code called
  // updateConfig exactly once and never read. On the success path the migration must be
  // trace-identical — a mirror that pays for a re-read on every theme flip is a different
  // program, not the same one told the truth.
  assert.deepEqual(b.trace, [['write', 'dark']], 'the success path must not consult the config');
});

/* ────────────────── case 2 — refused, and the re-read carries the truth ────────── */

test('t-773 case 2: a refused mirror re-reads and names the palette that IS persisted', async () => {
  const { mirrorTerminalTheme, mirrorNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, config: { terminalTheme: 'light' } });
  const out = await mirrorTerminalTheme('dark', b.deps);
  assert.deepEqual(out, {
    state: 'refused', persisted: 'light',
    cause: 'EACCES: permission denied, open config.json'
  });
  assert.deepEqual(b.trace, [['write', 'dark'], ['read']],
    'the persisted value cannot come from the rejection — it has to be re-read');
  assert.equal(mirrorNoticeKey(out), 'terminalTheme.mirror.refusedLight');
});

test('t-773 case 2: the re-read reporting the OPPOSITE of the request is reported as such', async () => {
  // Not the same test twice: this is the direction that proves the outcome follows the
  // DISK rather than echoing the request back with a warning glued on.
  const { mirrorTerminalTheme, mirrorNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, config: { terminalTheme: 'dark' } });
  const out = await mirrorTerminalTheme('light', b.deps);
  assert.equal(out.persisted, 'dark');
  assert.equal(mirrorNoticeKey(out), 'terminalTheme.mirror.refusedDark');
});

test("t-773 case 2: NOTHING persisted is a MEASUREMENT ('none'), not an unknown", async () => {
  const { mirrorTerminalTheme, mirrorNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, config: { autoMode: true } });
  const out = await mirrorTerminalTheme('dark', b.deps);
  assert.deepEqual(out, { state: 'refused', persisted: 'none', cause: EACCES.message });
  assert.equal(mirrorNoticeKey(out), 'terminalTheme.mirror.refusedNone',
    'a config we READ that holds no theme tells us new agents take the default — ' +
    'collapsing that into "not known" sends the operator somewhere else');
});

/* ────────────────────── case 3 — unreadable, so claim NEITHER ──────────────────── */

test('t-773 case 3: the re-read failing yields an explicit unknown carrying NO value', async () => {
  const { mirrorTerminalTheme, mirrorNoticeKey } = load();
  const b = bridge({ writeFails: EACCES, readFails: new Error('config.json is unreadable') });
  const out = await mirrorTerminalTheme('dark', b.deps);
  assert.equal(out.state, 'unknown');
  assert.equal(out.cause, EACCES.message, 'the cause is the WRITE\'s, which is what failed');
  // STRUCTURAL, not incidental: an unknown must not share a representation with a
  // measured value, or a caller renders one as the other.
  assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  assert.equal(mirrorNoticeKey(out), 'terminalTheme.mirror.unknown');
});

test('t-773 case 3: a config that comes back absent or uninterpretable is also unknown', async () => {
  const { mirrorTerminalTheme } = load();
  for (const config of [null, undefined, 'not a config', { terminalTheme: 'chartreuse' }]) {
    const b = bridge({ writeFails: EACCES, config });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.equal(out.state, 'unknown', `${JSON.stringify(config)} is not a palette we may claim`);
    // Kelly's M12, a REAL survivor of her mutant run against the shipped source: the structural
    // promise was asserted only on the read-THROWS path above, so writing a `persisted` into THIS
    // return left all 21 checks green. Nothing outside the module reads `.persisted` on an unknown
    // today, which is exactly why it would have rotted quietly — the property the design promises
    // has to be pinned on EVERY path that produces the variant, not on the one that happened to be
    // written first.
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state'],
      `an unknown from ${JSON.stringify(config)} must not carry a value either`);
  }
});

test('t-773: a write that throws SYNCHRONOUSLY is a refusal like any other', async () => {
  const { mirrorTerminalTheme } = load();
  const out = await mirrorTerminalTheme('dark', {
    write() { throw new Error('bridge exploded'); },
    read: () => Promise.resolve({ terminalTheme: 'light' })
  });
  assert.deepEqual(out, { state: 'refused', persisted: 'light', cause: 'bridge exploded' });
});

/* ──────────────── the bridge: an ABSENT bridge is a failure, not a success ─────── */

test('t-773: a missing config bridge REFUSES — it must never read as a landed write', async () => {
  const { bridgeDeps, mirrorTerminalTheme } = load();
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'cth');
  const prev = globalThis.cth;
  try {
    delete globalThis.cth;
    const out = await mirrorTerminalTheme('dark', bridgeDeps());
    assert.equal(out.state, 'unknown', 'no bridge means no write AND no re-read');
    assert.match(out.cause, /^bridge-unavailable$/);

    globalThis.cth = { getConfig: () => Promise.resolve({ terminalTheme: 'light' }) };
    const partial = await mirrorTerminalTheme('dark', bridgeDeps());
    assert.deepEqual(partial, {
      state: 'refused', persisted: 'light',
      cause: 'bridge-unavailable:updateConfig'
    }, 'a bridge missing only the WRITE still knows what is on disk');
  } finally {
    if (had) globalThis.cth = prev; else delete globalThis.cth;
  }
});

/* ───────────── the wiring: both sites actually call it (§2, two components) ─────── */

const wiring = [
  ['App.tsx', APP, 'appShell.header.lightTheme'],
  ['FullscreenTerminal.tsx', FULLSCREEN, 'fullscreenTerminal.lightTheme']
];

for (const [name, file] of wiring) {
  test(`t-773 wiring: ${name} mirrors through the hook, not through a bare void`, () => {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/void\s+window\.cth\.updateConfig\(\{\s*terminalTheme/.test(src),
      'the bare void is the defect itself');
    assert.match(src, /useTerminalThemeMirror\b/, 'the site must import the shared hook');
    assert.match(src, /terminalThemeMirror\.mirror\(next\)/, 'and actually call it — ' +
      'something existing is not something being wired');
    assert.match(src, /terminalThemeMirror\.notice/,
      'and render the reason; an outcome computed and dropped is the old defect in a new shape');
    assert.match(src, /role="status"[\s\S]{0,400}terminalThemeMirror\.notice/,
      'the reason must reach a screen reader too — a ring and a tooltip reach neither');
  });
}

/* ───────────── N2 — two quick toggles: the last to RESOLVE must not win ────────── */

test('t-773 N2: an EARLIER write settling LAST is refused, so it cannot overwrite the current answer', () => {
  const { createMirrorSequence } = loadSequence();
  const seq = createMirrorSequence();
  const first = seq.issue();
  const second = seq.issue();
  // The second click resolves first — the realistic race, since the first write is the slow one.
  assert.equal(seq.accepts(second), true, 'the newest answer is the one on screen');
  assert.equal(seq.accepts(first), false,
    'the stale answer describes a request the user already superseded; letting it through is the '
    + 'defect in its most confusing form — a notice about a theme that is no longer the one asked for');
});

test('t-773 N2: ordinary sequential toggles are all accepted', () => {
  // This test used to issue three tickets BEFORE settling any and call that "in order". It is
  // not: three in flight at once is the race, not the ordinary case. Ordinary is ask, get an
  // answer, ask again — and the guard must not swallow that, which would be a cure worse than N2.
  const { createMirrorSequence } = loadSequence();
  const seq = createMirrorSequence();
  for (let i = 0; i < 3; i++) {
    assert.equal(seq.accepts(seq.issue()), true, `toggle ${i + 1} answered before the next is asked`);
  }
});

test('t-773 N2 (R4): the answer to a SUPERSEDED question is dropped even when it comes back first', () => {
  // Angela's R4, the hole the first version left: guarding against what has SETTLED assumes
  // answers arrive in the order they were asked for. A(v1) can be refused and re-read before
  // B(v2) lands, so it settles FIRST and — against `settled === 0` — was accepted, painting the
  // pre-edit value back over the user's newer one.
  const { createMirrorSequence } = loadSequence();
  const seq = createMirrorSequence();
  const a = seq.issue();
  const b = seq.issue();
  assert.equal(seq.accepts(a), false, 'A is stale the moment B is asked, whatever the order back');
  assert.equal(seq.accepts(b), true, 'and B, the live question, is still answerable');
});

test('t-773 N2: the same ticket cannot settle twice', () => {
  const { createMirrorSequence } = loadSequence();
  const seq = createMirrorSequence();
  const only = seq.issue();
  assert.equal(seq.accepts(only), true);
  assert.equal(seq.accepts(only), false, 'a settled ticket is spent');
});

test('t-773 N2 wiring: the hook takes a ticket and gates setOutcome on it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/src/design/useTerminalThemeMirror.ts'), 'utf8');
  assert.match(src, /from '\.\/mirrorSequence'/, 'the guard lives in its own module since phase 3');
  assert.match(src, /createMirrorSequence\(\)/, 'and the hook must own a sequence');
  assert.match(src, /const ticket = sequence\.current\.issue\(\)/, 'and take a ticket BEFORE the write');
  assert.match(src, /if \(sequence\.current\.accepts\(ticket\)\) setOutcome\(settled\)/,
    'and gate the state update on it — a sequence computed and ignored is the defect untouched');
});

/* ───────────────────────────── removal-red controls ───────────────────────────── */

/** Which of the case tests a mutant fells, by NAME. Counts hide substitution. */
async function redsUnder(mutate) {
  const { mirrorTerminalTheme, mirrorNoticeKey } = load(mutate);
  const red = [];
  const check = async (label, fn) => { try { await fn(); } catch { red.push(label); } };

  await check('case1', async () => {
    const b = bridge({ config: { terminalTheme: 'light' } });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.deepEqual(out, { state: 'mirrored', persisted: 'dark' });
    assert.deepEqual(b.trace, [['write', 'dark']]);
  });
  await check('case2-theme', async () => {
    const b = bridge({ writeFails: EACCES, config: { terminalTheme: 'light' } });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.equal(out.state, 'refused');
    assert.equal(out.persisted, 'light');
    assert.equal(mirrorNoticeKey(out), 'terminalTheme.mirror.refusedLight');
  });
  await check('case2-none', async () => {
    const b = bridge({ writeFails: EACCES, config: { autoMode: true } });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.equal(out.state, 'refused');
    assert.equal(out.persisted, 'none');
  });
  await check('case3', async () => {
    const b = bridge({ writeFails: EACCES, readFails: new Error('unreadable') });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.equal(out.state, 'unknown');
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  });
  // The OTHER path that produces an unknown. Kelly's M12 survived because only the one above
  // existed here: two paths, one promise, and a mutant only has to pick the unpinned one.
  await check('case3-absent', async () => {
    const b = bridge({ writeFails: EACCES, config: null });
    const out = await mirrorTerminalTheme('dark', b.deps);
    assert.equal(out.state, 'unknown');
    assert.deepEqual(Object.keys(out).sort(), ['cause', 'state']);
  });
  return red.sort();
}

test('t-773 REMOVAL-RED: deleting the re-read fells case 2 ONLY', async () => {
  // The mutant is the design decision itself: answer from the rejection alone. It must
  // fell exactly the cases that depend on knowing what is on disk — and the neighbours
  // must survive, or the control vouches for nothing (Kelly's mutant precision).
  const reds = await redsUnder((text) => text.replace(
    /  try \{\n    const persisted = persistedIn\(await deps\.read\(\)\);[\s\S]*?\n  \}\n\}/,
    "  return { state: 'unknown', cause };\n}"));
  assert.deepEqual(reds, ['case2-none', 'case2-theme'],
    'case 1 and case 3 must stay green under this mutant');
});

test("t-773 REMOVAL-RED: collapsing the measured 'none' into an unknown fells case 2-none ONLY", async () => {
  const reds = await redsUnder((text) => text.replace(
    "  if (v === undefined || v === null) return 'none';\n", ''));
  assert.deepEqual(reds, ['case2-none'],
    'the measured-absence distinction must be felt by exactly one case');
});

test('t-773 REMOVAL-RED: a success that pays for a re-read fells case 1 ONLY', async () => {
  // The equivalence obligation in the other direction: the migration must not quietly
  // turn every theme flip into two IPC round trips.
  const reds = await redsUnder((text) => text.replace(
    "    await deps.write({ terminalTheme: next });\n    return { state: 'mirrored', persisted: next };",
    "    await deps.write({ terminalTheme: next });\n    await deps.read();\n    return { state: 'mirrored', persisted: next };"));
  assert.deepEqual(reds, ['case1']);
});

test("t-773 N2 REMOVAL-RED: `<=` weakened to `<` lets a ticket settle twice", () => {
  // The off-by-one that looks harmless. It does NOT break the race fix — a stale EARLIER
  // ticket is still refused — so only the double-settle case can catch it, which is why
  // that case is a test of its own rather than an afterthought in the race one.
  const { createMirrorSequence } = loadSequence((text) =>
    text.replace('if (ticket !== issued || ticket <= settled) return false;',
                 'if (ticket !== issued || ticket < settled) return false;'));
  const seq = createMirrorSequence();
  const only = seq.issue();
  assert.equal(seq.accepts(only), true);
  assert.equal(seq.accepts(only), true, 'under the mutant a spent ticket settles again — the defect, on demand');

  // PRECISION: the race itself must STILL be refused under this mutant, or the control
  // would be felling everything and vouching for nothing.
  const s2 = createMirrorSequence();
  const first = s2.issue(), second = s2.issue();
  assert.equal(s2.accepts(second), true);
  assert.equal(s2.accepts(first), false, 'the neighbour behaviour survives the mutant');
});

test("t-773 M12 REMOVAL-RED (Kelly): an unknown smuggling a value on the ABSENT path is caught", async () => {
  // Kelly's mutant run against the SHIPPED source found this one alive: the design's structural
  // promise — an unknown must not share a representation with a measured value — was asserted on
  // the read-THROWS path only, so writing a `persisted` into the absent/uninterpretable return
  // left all 21 checks green. Pinned here so it cannot return, and asserted for PRECISION: only
  // the absent path goes red, and the read-THROWS neighbour survives.
  const reds = await redsUnder((text) => text.replace(
    "    if (persisted === undefined) return { state: 'unknown', cause };",
    "    if (persisted === undefined) return { state: 'unknown', cause, persisted: 'light' } as PersistedTerminalTheme & { state: 'unknown'; cause: string };"));
  assert.deepEqual(reds, ['case3-absent'],
    'the read-THROWS unknown must stay green, or this control fells everything and vouches for nothing');
});

for (const [name, file] of wiring) {
  test(`t-773 REMOVAL-RED: ${name} put back to a bare void is caught`, () => {
    const src = fs.readFileSync(file, 'utf8')
      .replace(/terminalThemeMirror\.mirror\(next\)/, 'void window.cth.updateConfig({ terminalTheme: next })');
    assert.ok(/void\s+window\.cth\.updateConfig\(\{\s*terminalTheme/.test(src),
      'the mutant must actually reintroduce the defect, or it controls nothing');
    assert.ok(!/terminalThemeMirror\.mirror\(next\)/.test(src),
      'and the wiring assertion the site test makes must now fail');
  });
}

/* ───────────────────────────── the copy exists, in every locale ────────────────── */

test('t-773: every outcome the mirror can report has a sentence in every locale', () => {
  const locales = fs.readdirSync(path.join(ROOT, 'src/renderer/src/i18n/locales'))
    .filter((f) => f.endsWith('.json'));
  assert.ok(locales.length >= 4, 'the four shipped locales');
  const { mirrorNoticeKey } = load();
  const keys = [
    mirrorNoticeKey({ state: 'refused', persisted: 'light', cause: 'x' }),
    mirrorNoticeKey({ state: 'refused', persisted: 'dark', cause: 'x' }),
    mirrorNoticeKey({ state: 'refused', persisted: 'none', cause: 'x' }),
    mirrorNoticeKey({ state: 'unknown', cause: 'x' })
  ];
  assert.equal(new Set(keys).size, 4, 'four outcomes, four distinct sentences');
  for (const f of locales) {
    const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales', f), 'utf8'));
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), json);
      assert.equal(typeof v, 'string', `${f} is missing ${k}`);
      assert.ok(v.includes('{{cause}}'), `${f}'s ${k} must carry the cause — a refusal with no reason is the t-774 defect`);
    }
  }
});
