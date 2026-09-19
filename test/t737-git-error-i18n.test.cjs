'use strict';

/**
 * t-737: the git error channel reaches the screen in the user's language.
 *
 * WHAT THIS GUARDS, AND WHY IT IS SHAPED LIKE THIS.
 *
 * `src/renderer/src/i18n/gitError.ts` translates the errors the APP composes in
 * `src/main/git.ts` by matching their prose — prose we own, but prose all the
 * same. That is a real weakness: edit a literal in `git.ts` and its translation
 * stops matching, the message quietly falls through to the generic frame, and
 * the screen still looks fine. English where Spanish belongs, with nothing red.
 *
 * A comment asking the next person to remember both sides would not survive.
 * So the binding is mechanical: this suite READS THE LITERALS OUT OF `git.ts`
 * and fails when one of them stops classifying. The table below must list every
 * literal the file composes — not one more, not one fewer — so ADDING an error
 * to `git.ts` is red until it is given a code, and EDITING one is red until the
 * classifier is edited with it. Drift becomes a failing test instead of a
 * silent language regression.
 *
 * The other half is the part deliberately NOT translated. git's own stderr is
 * not our text. Matching its wording to translate it would rebuild in the
 * renderer exactly the dependency on git's prose that t-736 removed from main,
 * and would break on any git that rephrases a message. It is framed instead,
 * verbatim inside a translated sentence — and there is a control below that
 * fails if someone ever "improves" that into a mistranslation.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const GIT_TS = path.join(ROOT, 'src/main/git.ts');
const MODULE_TS = path.join(ROOT, 'src/renderer/src/i18n/gitError.ts');
const LOCALES = path.join(ROOT, 'src/renderer/src/i18n/locales');

/** Load the REAL module, not a copy of its rules. A copy would drift too. */
function loadModule() {
  const src = fs.readFileSync(MODULE_TS, 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
  return mod.exports;
}

const { classifyGitError, translateGitError } = loadModule();

/**
 * Every error literal `git.ts` composes, exactly as it appears in that file.
 *
 * `sample` instantiates the template placeholders the way git.ts would at
 * runtime; a literal with a plural ternary gets one sample per branch, because
 * "1 uncommitted change" and "2 uncommitted changes" are two different strings
 * and a classifier that only handles one of them is half broken.
 */
const LITERALS = [
  { src: 'path escapes repository root', samples: ['path escapes repository root'], code: 'pathEscapes' },
  { src: 'invalid revision', samples: ['invalid revision'], code: 'invalidRevision' },
  { src: 'file too large to diff (>2 MB)', samples: ['file too large to diff (>2 MB)'], code: 'fileTooLarge' },
  {
    src: 'file too large to diff (${(s.size / 1048576).toFixed(1)} MB)',
    samples: ['file too large to diff (2.4 MB)', 'file too large to diff (12.0 MB)'],
    code: 'fileTooLargeMb',
  },
  {
    src: 'could not verify a clean tree: ${st.error}',
    samples: ['could not verify a clean tree: invalid revision'],
    code: 'cleanTreeUnverifiable',
  },
  {
    src: "working tree has ${dirty} uncommitted change${dirty === 1 ? '' : 's'} — commit or stash first",
    samples: [
      'working tree has 1 uncommitted change — commit or stash first',
      'working tree has 7 uncommitted changes — commit or stash first',
    ],
    code: 'dirtyTree',
  },
  {
    src: "'${ref}' is checked out in another worktree: ${holder.path}",
    samples: ["'main' is checked out in another worktree: /home/u/wt-kevin"],
    code: 'heldByWorktree',
  },
  { src: 'git exited ${code}', samples: ['git exited 128'], code: 'gitExited' },
];

/** Pull every quoted literal off any line of git.ts that composes an `error:`. */
function literalsInGitTs() {
  const out = new Set();
  const src = fs.readFileSync(GIT_TS, 'utf8');
  for (const line of src.split('\n')) {
    if (!/\berror:/.test(line)) continue;
    for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'/g)) {
      // Skip the single-quoted `'error' in st` style guards and other short keys.
      if (m[1].includes(' ')) out.add(m[1]);
    }
    for (const m of line.matchAll(/`((?:[^`\\]|\\.)*)`/g)) out.add(m[1]);
  }
  return out;
}

test('t737: the table covers git.ts EXACTLY — a new or renamed error is red, never silently English', () => {
  const found = literalsInGitTs();
  const tabled = new Set(LITERALS.map((l) => l.src));
  const missing = [...found].filter((l) => !tabled.has(l));
  const stale = [...tabled].filter((l) => !found.has(l));
  assert.deepEqual(
    { missing, stale },
    { missing: [], stale: [] },
    'git.ts composes an error this suite does not know about (missing), or this suite ' +
      'still expects one git.ts no longer composes (stale). Either way the translation ' +
      'and the message have drifted apart — give the new text a code in gitError.ts.'
  );
});

test('t737: every literal git.ts composes classifies to a real code', () => {
  for (const { src, samples, code } of LITERALS) {
    for (const s of samples) {
      const got = classifyGitError(s);
      assert.equal(got.code, code, `${JSON.stringify(s)} (from ${JSON.stringify(src)}) classified as ${got.code}`);
      assert.notEqual(got.code, 'fromGit', `${JSON.stringify(s)} fell through to the generic frame`);
    }
  }
});

test('t737: the values are lifted out, not swallowed — a number in the message survives', () => {
  assert.deepEqual(classifyGitError('working tree has 7 uncommitted changes — commit or stash first').params, { count: 7 });
  assert.deepEqual(classifyGitError('file too large to diff (2.4 MB)').params, { mb: '2.4' });
  assert.deepEqual(classifyGitError('git exited 128').params, { code: 128 });
  assert.deepEqual(classifyGitError("'main' is checked out in another worktree: /home/u/wt-kevin").params, {
    ref: 'main',
    path: '/home/u/wt-kevin',
  });
});

test("t737: the nested error inside 'could not verify a clean tree' is translated too, not left raw", () => {
  const c = classifyGitError('could not verify a clean tree: invalid revision');
  assert.equal(c.code, 'cleanTreeUnverifiable');
  assert.equal(c.inner, 'invalid revision');
  const t = (key, params) => `${key}(${JSON.stringify(params ?? {})})`;
  const out = translateGitError('could not verify a clean tree: invalid revision', t);
  assert.match(out, /gitError\.invalidRevision/, 'the inner error must itself go through the table');
});

test("t737: git's own stderr is FRAMED, never mistranslated, and its words survive verbatim", () => {
  const stderr = "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.";
  const c = classifyGitError(stderr);
  assert.equal(c.code, 'fromGit');
  assert.equal(c.params.detail, stderr, "git's text must reach the frame unedited — it is quoted in bug reports");
});

test('t737 CONTROL: matching is anchored — git prose that CONTAINS one of our phrases is still git prose', () => {
  // Unanchored matching would turn this into a confident, wrong message about a
  // revision the user never typed. A wrong translation beats no translation only
  // in the sense that it is worse.
  for (const s of [
    "fatal: invalid revision in the packed-refs file",
    'error: path escapes repository root is not a known option',
    'hint: working tree has 3 uncommitted changes — commit or stash first, says the hook',
  ]) {
    assert.equal(classifyGitError(s).code, 'fromGit', `${JSON.stringify(s)} must stay framed`);
  }
});

test('t737 CONTROL: a drifted literal stops classifying — this is the failure the suite exists to catch', () => {
  // Exactly what an innocent copy-edit in git.ts would produce.
  assert.equal(classifyGitError('Invalid revision').code, 'fromGit');
  assert.equal(classifyGitError('invalid revision.').code, 'fromGit');
  assert.equal(classifyGitError('working tree has 7 uncommitted changes - commit or stash first').code, 'fromGit');
});

test('t737: an empty or absent error is its own message, never an empty red box', () => {
  for (const v of ['', '   ', null, undefined, 42]) assert.equal(classifyGitError(v).code, 'empty');
});

test('t737: every code has a string in EVERY locale, and each one interpolates', () => {
  const codes = [...new Set([...LITERALS.map((l) => l.code), 'fromGit', 'empty'])];
  for (const file of ['en.json', 'es-AR.json', 'ar.json', 'zh-CN.json']) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8'));
    assert.ok(j.gitError, `${file}: no gitError section`);
    for (const code of codes) {
      const v = j.gitError[code];
      assert.equal(typeof v, 'string', `${file}: gitError.${code} missing`);
      assert.notEqual(v.trim(), '', `${file}: gitError.${code} is empty`);
    }
    for (const [code, ph] of [['fileTooLargeMb', 'mb'], ['dirtyTree', 'count'], ['gitExited', 'code'], ['fromGit', 'detail'], ['cleanTreeUnverifiable', 'detail']]) {
      assert.ok(
        j.gitError[code].includes(`{{${ph}}}`),
        `${file}: gitError.${code} dropped its {{${ph}}} placeholder — the value would vanish from the screen`
      );
    }
    for (const [code, ph] of [['heldByWorktree', 'ref'], ['heldByWorktree', 'path']]) {
      assert.ok(j.gitError[code].includes(`{{${ph}}}`), `${file}: gitError.${code} dropped {{${ph}}}`);
    }
  }
});

test('t737: no locale uses an i18next plural suffix — the parity guard could never match ar', () => {
  // en has two plural categories, ar has six. A `_one`/`_other` pair here would
  // make an exact-key-path parity guard unsatisfiable for Arabic, so every
  // gitError string is phrased to read correctly for any count.
  for (const file of ['en.json', 'es-AR.json', 'ar.json', 'zh-CN.json']) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8'));
    for (const k of Object.keys(j.gitError)) {
      assert.doesNotMatch(k, /_(zero|one|two|few|many|other)$/, `${file}: gitError.${k} is a plural key`);
    }
  }
});

/** Compiled, so a comment can neither satisfy nor defeat the check (t-733). */
function compiled(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  return ts.transpileModule(src, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
      removeComments: true,
    },
  }).outputText;
}

const SITES = [
  'src/renderer/src/components/GitTab.tsx',
  'src/renderer/src/ide/GitPanes.tsx',
  'src/renderer/src/ide/IdePanel.tsx',
];

test('t737: no screen renders a raw git error any more — all 11 sites go through the door', () => {
  let wrapped = 0;
  for (const rel of SITES) {
    const js = compiled(rel);
    // Every `.error` handed to a setter or stored as a rendered `error:` field
    // must be inside translateGitError(...). The raw forms are named so the
    // failure says which shape came back.
    for (const re of [
      /setError\(\s*[A-Za-z_$][\w$]*\.error\s*\)/g,
      /setNote\(\s*[A-Za-z_$][\w$]*\.error\s*\)/g,
      /\?\?\s*[A-Za-z_$][\w$]*\.error\b/g,
      /:\s*[A-Za-z_$][\w$]*\.error\s*[,}]/g,
    ]) {
      const hits = [...js.matchAll(re)].map((m) => m[0]);
      assert.deepEqual(hits, [], `${rel}: a raw git error still reaches the screen: ${hits.join(' | ')}`);
    }
    wrapped += [...js.matchAll(/translateGitError\(/g)].length;
  }
  assert.equal(wrapped, 11, 'the card counts 11 display sites; every one of them must be wrapped');
});

test('t737 CONTROL: the raw-render check really does fire on the shape it is looking for', () => {
  // Proof the regexes above are not vacuous: the pre-t-737 spelling must match.
  const before = "setNote(res.error); setError(b.error); x = prev ?? l.error; y = { error: res.error, z: 1 };";
  const fired = [
    /setError\(\s*[A-Za-z_$][\w$]*\.error\s*\)/,
    /setNote\(\s*[A-Za-z_$][\w$]*\.error\s*\)/,
    /\?\?\s*[A-Za-z_$][\w$]*\.error\b/,
    /:\s*[A-Za-z_$][\w$]*\.error\s*[,}]/,
  ].filter((re) => re.test(before));
  assert.equal(fired.length, 4, 'every raw-render shape must be detectable, or the check above proves nothing');
});
