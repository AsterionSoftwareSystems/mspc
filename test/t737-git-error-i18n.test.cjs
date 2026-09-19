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
  {
    src: 'git is not installed, or not on PATH',
    samples: ['git is not installed, or not on PATH'],
    code: 'gitMissing',
  },
  {
    src: 'the repository folder no longer exists',
    samples: ['the repository folder no longer exists'],
    code: 'repoGone',
  },
];

/**
 * Every error message `git.ts` composes, read out of its SYNTAX TREE.
 *
 * This was a line-by-line regex until t-746, and it failed in both directions.
 * Oscar measured both on the real file:
 *
 *   - THE SAME message written with DOUBLE quotes escaped completely, and the
 *     suite stayed green. Not because the table was out of date — because the
 *     table and the extractor lost it TOGETHER, so they still agreed. That is
 *     comparing an absence with an absence: the literal then travels
 *     unclassified, lands in `fromGit`, and reaches the user as "Git rejected
 *     the operation: <our own sentence>", which is the exact outcome t-737
 *     exists to prevent, with nothing red anywhere.
 *   - A COMMENT containing `return 'some text'` was read as a message and
 *     turned the suite red for a string that does not exist at runtime.
 *
 * A regex sees characters; the thing being guarded is a program. So ask the
 * compiler instead: comments are not nodes, and quote style is not a property
 * of a StringLiteral, which makes both failures unrepresentable rather than
 * merely fixed. `getText()` is used for templates so the table keeps holding
 * the source spelling, `${…}` and all.
 *
 * WHAT COUNTS AS A MESSAGE, structurally. Two positions, and no list of names
 * to keep up to date:
 *   1. anything in the expression that produces an `{ error: … }` value;
 *   2. the returned literals of a function CALLED from such an expression —
 *      which is what `enoentMessage` is (t-743).
 * Rule 2 is why this is not simply "every returned string in the file".
 * `runGit` returns `new Promise(…)` whose body holds 'git', 'SIGKILL', 'close';
 * `agentBranchFor` returns `agent/${slug}`, a branch name. Those are returned
 * strings and none of them is a message. Being reachable from an `error:` is
 * what makes a string one, so that is what gets asked.
 */
function literalsInSource(src) {
  const sf = ts.createSourceFile('git.ts', src, ts.ScriptTarget.ES2020, true);
  const out = new Set();
  const helpers = new Set();

  const textOf = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isTemplateExpression(n)) return n.getText().slice(1, -1); // drop the backticks
    return null;
  };

  // `'ENOENT'` in `code === 'ENOENT' ? … : …` sits inside an `error:` initializer
  // but is a tag being compared, not a sentence being shown. Excluded by what it
  // IS — an operand of a comparison — rather than by a guess about its shape.
  // The old "must contain a space" heuristic would have dropped a one-word
  // message silently, which is the same class of bug as the one above.
  const isComparisonOperand = (n) =>
    n.parent &&
    ts.isBinaryExpression(n.parent) &&
    [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
     ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(n.parent.operatorToken.kind);

  // A literal's insides are CODE, not message: `${dirty === 1 ? '' : 's'}` lives
  // inside the dirty-tree template, and descending into it harvested '' and 's'
  // as if they were sentences. So literal collection stops at the literal — its
  // own text already carries the substitutions, via getText().
  const addLiterals = (node) => {
    const t = textOf(node);
    if (t !== null) {
      if (!isComparisonOperand(node)) out.add(t);
      return;
    }
    node.forEachChild(addLiterals);
  };

  // Call detection keeps walking THROUGH literals, so a helper invoked inside a
  // substitution is still found. Stopping both walks at the same place would
  // have left exactly the kind of silent hole this rewrite is closing.
  const findCalls = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) helpers.add(node.expression.text);
    node.forEachChild(findCalls);
  };

  const collect = (node) => { addLiterals(node); findCalls(node); };

  const findErrorValues = (node) => {
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'error') {
      collect(node.initializer);
    }
    node.forEachChild(findErrorValues);
  };
  findErrorValues(sf);

  // Every named callable, however it is spelled. t-746 looked only for
  // `ts.isFunctionDeclaration`, so `const m = () => '…'` and
  // `const m = function () {…}` were invisible — wire one of those to an
  // `error:` and its message travelled unclassified with the suite at 18/18
  // (Oscar measured it end-to-end against the real file). How a function is
  // declared says nothing about whether it produces a message.
  const declOf = new Map();
  const indexDecls = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) declOf.set(node.name.text, node);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      declOf.set(node.name.text, node.initializer);
    }
    node.forEachChild(indexDecls);
  };
  indexDecls(sf);

  // Then a FIXED POINT rather than one pass. A helper's body can name another
  // helper, which can name a third; t-746 resolved exactly one level, and
  // whether it caught two depended on DECLARATION ORDER — B was found when it
  // happened to be declared after A, missed otherwise. A pin whose answer moves
  // when you reorder a file is not guarding the file. Indexing first and
  // iterating until nothing new appears makes the order irrelevant.
  const seen = new Set();
  for (;;) {
    const pending = [...helpers].filter((name) => !seen.has(name) && declOf.has(name));
    if (pending.length === 0) break; // nothing new named: the set is closed
    for (const name of pending) {
      seen.add(name);
      const fn = declOf.get(name);
      if (!fn.body) continue;
      // A concise arrow body IS the returned expression — there is no
      // ReturnStatement to find, so `() => 'message'` would yield nothing.
      if (!ts.isBlock(fn.body)) {
        collect(fn.body);
        continue;
      }
      const returns = (n) => {
        if (ts.isReturnStatement(n) && n.expression) collect(n.expression);
        // do not descend into a nested function: its returns are its own
        if (!ts.isFunctionDeclaration(n) && !ts.isFunctionExpression(n) && !ts.isArrowFunction(n)) {
          n.forEachChild(returns);
        }
      };
      fn.body.forEachChild(returns);
    }
  }

  return out;
}

function literalsInGitTs() {
  return literalsInSource(fs.readFileSync(GIT_TS, 'utf8'));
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
  // 11 from t-737, +1 from t-740: `load` in GitPanes used to drop its two failures
  // on the floor, so they were not on the card's list of sites that SHOW an error.
  assert.equal(wrapped, 12, 'every display site must go through the one door');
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

/**
 * t-740: git's own stderr must NEVER be classified as one of our messages.
 *
 * This is the rule the rest of the module leans on, and until now nothing
 * enforced it directly: the anchoring control below uses sentences I wrote
 * while thinking about the problem, which is exactly the wrong author for
 * this particular corpus. Oscar's probe made the hole concrete — add one
 * innocent-looking line mapping `not a git repository` to a code of ours and
 * every test here stayed green, while the renderer quietly started
 * mistranslating git.
 *
 * So the corpus is REAL. It runs git, in C locale, the way t-736 guarantees it,
 * and takes whatever it says. Every line must land in `fromGit`. A frozen set
 * runs alongside it so the assertion still means something in an environment
 * where spawning git is not possible — the live half is the canary for a git
 * that rephrases a message, the frozen half is the regression floor.
 */
const cp = require('node:child_process');
const os = require('node:os');

/** Real git, real failures, C locale, first line only (what the UI shows). */
function liveCorpus() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't740-repo-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 't740-bare-'));
  const run = (cwd, ...args) => {
    const r = cp.spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    return (r.stderr || '').trim().split('\n')[0];
  };
  try {
    cp.spawnSync('git', ['init', '-q', '.'], { cwd: repo });
    return [
      run(bare, 'status'),
      run(repo, 'switch', 'nope'),
      run(repo, 'rev-parse', '--verify', 'nada'),
      run(repo, 'checkout', 'inexistente'),
      run(repo, 'merge', 'nope'),
      run(repo, 'push', 'origin', 'main'),
      run(repo, 'cat-file', '-p', 'deadbeef'),
      run(repo, 'worktree', 'add', '/proc/nope', 'main'),
    ].filter(Boolean);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
}

/** Captured from real git. These must classify as git's words forever. */
const FROZEN_STDERR = [
  "fatal: not a git repository (or any of the parent directories): .git",
  "fatal: invalid reference: nope",
  "fatal: Needed a single revision",
  "error: pathspec 'inexistente' did not match any file(s) known to git",
  "fatal: 'origin' does not appear to be a git repository",
  "fatal: Not a valid object name deadbeef",
  "fatal: could not create work tree dir '/proc/nope': Permission denied",
  "error: Your local changes to the following files would be overwritten by checkout:",
  "fatal: The current branch main has no upstream branch.",
  "hint: Updates were rejected because the remote contains work that you do not have locally.",
];

test('t740: every frozen line of real git stderr stays git\'s words, never one of ours', () => {
  for (const line of FROZEN_STDERR) {
    const c = classifyGitError(line);
    assert.equal(c.code, 'fromGit', `git said ${JSON.stringify(line)} and we claimed it as ${c.code}`);
    assert.equal(c.params.detail, line, 'the detail must survive verbatim');
  }
});

test('t740: a LIVE git, in C locale, cannot produce a line we claim as our own', (t) => {
  const probe = cp.spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    t.skip('no git on PATH — the frozen corpus above still holds the line');
    return;
  }
  const corpus = liveCorpus();
  assert.ok(corpus.length >= 6, `expected real stderr from git, got ${corpus.length} lines`);
  const stolen = corpus.filter((s) => classifyGitError(s).code !== 'fromGit');
  assert.deepEqual(stolen, [], 'these came from git itself and must be framed, not translated');
});

test("t740 CONTROL: the corpus really would catch someone translating git's stderr", () => {
  // Oscar's M5, verbatim in shape: one innocent-looking rule that starts
  // claiming git's words. It must be impossible for this to stay green.
  const claimNotARepo = (s) =>
    /not a git repository/i.test(s) ? { code: 'invalidRevision', params: {} } : classifyGitError(s);
  const victims = FROZEN_STDERR.filter((s) => claimNotARepo(s).code !== 'fromGit');
  assert.ok(
    victims.length > 0,
    'the corpus must contain at least one line that such a rule would steal, or it guards nothing'
  );
});

/**
 * t-746: the two failures Oscar measured in the old line-by-line extractor.
 *
 * Both controls come in pairs. An assertion that something is NOT found passes
 * just as happily when nothing is found at all, so each one is twinned with the
 * same text in a position where it MUST be found. That is the shape of the bug
 * being guarded against here: the old extractor and the table lost a literal
 * together and agreed about it, which is an absence compared with an absence.
 */

const MESSAGE = 'the remote refused the push';

/** git.ts in miniature: a message helper reached from an `error:` value. */
function sourceWithHelper(quote) {
  return `
function pushMessage(): string {
  return ${quote}${MESSAGE}${quote};
}
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: pushMessage() };
}
`;
}

test('t746 CONTROL: quote style is not a property of a message — double quotes are found too', () => {
  const single = literalsInSource(sourceWithHelper("'"));
  const double = literalsInSource(sourceWithHelper('"'));

  // The positive twin: the single-quoted spelling is found, so "found" means something.
  assert.ok(single.has(MESSAGE), 'the single-quoted message must be found');
  // The bug: the OLD regex read `return '…'` and saw nothing here, so the table
  // never learned the message existed and the suite stayed green while it
  // reached users unclassified.
  assert.ok(double.has(MESSAGE), 'a double-quoted message escaped the extractor entirely');
  assert.deepEqual([...single].sort(), [...double].sort(), 'the two spellings must extract identically');
});

test('t746 CONTROL: a comment is not a program — text inside one is never a message', () => {
  const asCode = literalsInSource(`
function pushMessage(): string {
  return '${MESSAGE}';
}
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: pushMessage() };
}
`);
  const asComment = literalsInSource(`
// return '${MESSAGE}';
/* return '${MESSAGE}'; */
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: 'invalid revision' };
}
`);

  // Positive twin first: as real code the message IS found.
  assert.ok(asCode.has(MESSAGE), 'as code the message must be found, or the negative below proves nothing');
  // The old regex matched the characters and demanded a table entry for a
  // string that does not exist at runtime — a red for nothing.
  assert.ok(!asComment.has(MESSAGE), 'a commented-out message must not be treated as a real one');
  assert.ok(asComment.has('invalid revision'), 'while the real message beside the comment is still found');
});

test('t746 CONTROL: a returned string that never reaches an `error:` is not a message', () => {
  // `agentBranchFor` returns `agent/${slug}` — a branch name. A rule of "every
  // returned string in git.ts" would demand a locale key for it.
  const found = literalsInSource(`
function agentBranchFor(wtPath: string): string {
  return \`agent/\${basename(wtPath)}\`;
}
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: 'invalid revision' };
}
`);
  assert.deepEqual([...found], ['invalid revision'], 'only the error value counts as a message');
});

/**
 * t-747: the two holes Oscar measured in t-746's helper pass, same root.
 *
 * It walked once and looked only for `ts.isFunctionDeclaration`. So a helper
 * written as an arrow was invisible, and two-level indirection was resolved or
 * not depending on DECLARATION ORDER. Both let a wired message travel
 * unclassified with the suite green — the failure this pin exists to make
 * impossible.
 */

const WIRED_TAIL = `
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: msg() };
}
`;

test('t747 CONTROL: how a helper is DECLARED says nothing about whether it makes a message', () => {
  const shapes = {
    'function declaration': `function msg(): string { return 'the remote refused the push'; }`,
    'arrow, block body': `const msg = (): string => { return 'the remote refused the push'; };`,
    'arrow, concise body': `const msg = (): string => 'the remote refused the push';`,
    'function expression': `const msg = function (): string { return 'the remote refused the push'; };`,
  };
  for (const [shape, decl] of Object.entries(shapes)) {
    const found = literalsInSource(decl + WIRED_TAIL);
    assert.ok(
      found.has('the remote refused the push'),
      `${shape}: the message escaped the extractor, so nothing would ask for its translation`
    );
  }
});

test('t747 CONTROL: indirection resolves to a fixed point, and DECLARATION ORDER cannot change the answer', () => {
  const inner = `function deep(): string { return 'the remote refused the push'; }`;
  const outer = `function msg(): string { return deep(); }`;

  const declaredAfter = literalsInSource(`${outer}\n${inner}\n${WIRED_TAIL}`);
  const declaredBefore = literalsInSource(`${inner}\n${outer}\n${WIRED_TAIL}`);

  for (const [order, found] of [['callee declared after', declaredAfter], ['callee declared before', declaredBefore]]) {
    assert.ok(found.has('the remote refused the push'), `${order}: two-level indirection lost the message`);
  }
  assert.deepEqual(
    [...declaredAfter].sort(),
    [...declaredBefore].sort(),
    'reordering declarations must not change what the extractor sees'
  );
});

test('t747 CONTROL: indirection is followed as far as it goes, not one level', () => {
  const chain = `
function a(): string { return b(); }
function b(): string { return c(); }
function c(): string { return 'the remote refused the push'; }
export function doIt(): { ok: false; error: string } {
  return { ok: false, error: a() };
}
`;
  assert.ok(literalsInSource(chain).has('the remote refused the push'), 'a three-hop chain must still be reached');
});

test('t747: the extractor is not vacuous — an empty one would make every check above pass by not looking', () => {
  // Oscar checked this by hand on t-746 and it is worth pinning: a pin that
  // finds nothing agrees with a table that lists nothing, which is the same
  // "absence against absence" that started this whole line of work.
  const found = literalsInGitTs();
  assert.ok(found.size > 0, 'the extractor found NOTHING in git.ts — it is no longer reading the file');
  assert.equal(found.size, LITERALS.length, 'every literal git.ts composes is one the table names, and vice versa');
});
