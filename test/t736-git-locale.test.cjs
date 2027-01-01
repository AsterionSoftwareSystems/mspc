'use strict';

/**
 * t-736: git.ts's runGit read git in whatever language the app inherited, and this floor's git speaks es_AR.
 * checkoutRef recognises a branch held by another worktree by matching git's stderr against
 * /already checked out|already used by worktree/ — and that works today only because git 2.43 has not translated
 * that one string. Its neighbours already are ("fatal: referencia inválida: nope"), so the next git that translates
 * it silently turns "'x' is checked out in another worktree: <path>" back into raw Spanish stderr. Same bug as
 * t-731 S0's "nada para hacer commit", one module over (Kevin found it there; Oscar found it here).
 *
 * The fix is LC_ALL=C on the git child. The only claim that needs defending is that it changes NOTHING but the
 * language of error text, because runGit also carries DATA (status, log, blobs, diffs) to the UI. That claim is
 * pinned by running every exported reader through the fixed module and through a mutant WITHOUT LC_ALL=C, both
 * under es_AR, and requiring deep-equal results, over a repo with non-ASCII paths, subject and author.
 *
 * POSITIVE CONTROLS, on every run: the mutant must make the English-error property FAIL (a message that IS
 * translated today), and the data comparison must be able to see a difference (it does, on that same message).
 * And because the fix lives in the wrapper, a pin that the wrapper is the ONLY door: git.ts reaches child_process at
 * exactly one call site, in runGit, carrying LC_ALL=C — read from the AST, with Oscar's second door as its red control.
 * Real git in temp dirs. No app, no window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const GIT_TS = path.join(ROOT, 'src/main/git.ts');
const GIT = loadTs('src/main/git.ts');
const ENV_LINE = "spawn('git', args, { cwd, env: { ...process.env, LC_ALL: 'C' } })";
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't736-'));

function resolveFile(dir, request) {
  const base = path.resolve(dir, request);
  for (const c of [base, `${base}.ts`, path.join(base, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  throw new Error(`cannot resolve ${request} from ${dir}`);
}

/** git.ts with `edits` applied to its SOURCE text. Every anchor must match EXACTLY once: a replace whose literal
 *  stopped matching is a silent no-op, and a control that stopped mutating would pass for the wrong reason. */
function loadMutant(edits) {
  let src = fs.readFileSync(GIT_TS, 'utf8');
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    assert.equal(n, 1, `mutation anchor must match exactly once (matched ${n}): ${from.slice(0, 70)}`);
    src = src.replace(from, () => to);
  }
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true },
    fileName: GIT_TS
  });
  const mod = { exports: {} };
  const req = (r) => r.startsWith('.') ? loadTs(path.relative(ROOT, resolveFile(path.dirname(GIT_TS), r))) : require(r);
  new Function('module', 'exports', 'require', '__filename', '__dirname', out.outputText)(mod, mod.exports, req, GIT_TS, path.dirname(GIT_TS));
  return mod.exports;
}
const NO_C = loadMutant([[ENV_LINE, "spawn('git', args, { cwd })"]]);

// Setup git runs in C with an explicit identity, so the fixture never depends on the machine it runs on.
// t-2118: the identity goes in the ENV too. git ranks GIT_AUTHOR_*/GIT_COMMITTER_* above `-c user.*`, and the floor's
// gate exports them (bc12/F1: a decoy HOME has no identity), so with `-c` alone the author became the gate's and the
// 'José Ñúñez' assertion below went red on main under every gate run.
const FIXTURE_IDENTITY = { GIT_AUTHOR_NAME: 'José Ñúñez', GIT_AUTHOR_EMAIL: 'j@x', GIT_COMMITTER_NAME: 'José Ñúñez', GIT_COMMITTER_EMAIL: 'j@x' };
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=José Ñúñez', '-c', 'user.email=j@x', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', env: { ...process.env, ...FIXTURE_IDENTITY, LC_ALL: 'C' } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** A clean repo on `main` whose branch `held` is checked out in a second worktree. */
function cleanRepo() {
  const dir = tmpDir();
  const repo = path.join(dir, 'r');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'año ñ.txt'), 'ñandú — data\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'canción — ñ');
  git(repo, 'branch', 'held');
  const holder = path.join(dir, 'holder');
  git(repo, 'worktree', 'add', '-q', holder, 'held');
  return { repo, holder };
}

/** A repo with history and a DIRTY tree, every path and message non-ASCII: modified, renamed, untracked. */
function dirtyRepo() {
  const { repo } = cleanRepo();
  fs.writeFileSync(path.join(repo, 'plain'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'segundo: acción é');
  fs.appendFileSync(path.join(repo, 'año ñ.txt'), 'más\n');
  fs.writeFileSync(path.join(repo, 'nuevo ü.txt'), 'u');
  git(repo, 'mv', 'plain', 'plano é');
  return repo;
}

// `locale -a` can list es_AR.utf8 as "installed" on windows-2022's runner (likely via Git for
// Windows' own bundled MSYS locale data) while the git.exe binary that actually runs there never
// translates its own messages under it -- confirmed by a CI run where this listing was true but
// every control below still read English. Real git translation is a Linux distro-packaging
// matter (gettext .mo files bundled with the system git), so gate on that too (t-2154).
const HAS_ES = process.platform === 'linux'
  && (spawnSync('locale', ['-a'], { encoding: 'utf8' }).stdout || '').toLowerCase().includes('es_ar.utf8');
const SKIP_ES = HAS_ES ? false : 'the es_AR.utf8 locale is not installed on this machine, so git cannot be made to speak Spanish here';

/** Run `fn` with the app's environment in Spanish — LANGUAGE too, which gettext would otherwise prefer. */
async function inSpanish(fn) {
  const keys = ['LC_ALL', 'LANG', 'LANGUAGE'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.LC_ALL = 'es_AR.UTF-8'; process.env.LANG = 'es_AR.UTF-8'; process.env.LANGUAGE = 'es_AR:es';
  try { return await fn(); } finally {
    for (const k of keys) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  }
}

/** The property: an error git DOES translate reaches the app in English. */
async function propEnglishError(M, repo) {
  const res = await inSpanish(() => M.checkoutRef(repo, 'nope', false));
  assert.equal(res.ok, false);
  assert.match(res.error, /invalid reference: nope/, `git's error must be read in English, got: ${res.error}`);
}

test('t-736: an error git DOES translate under es_AR reaches the app in English', { skip: SKIP_ES }, async () => {
  await propEnglishError(GIT, cleanRepo().repo);
});

test('t-736 CONTROL: without LC_ALL=C the same property fails, and it fails because git spoke Spanish', { skip: SKIP_ES }, async () => {
  const { repo } = cleanRepo();
  await assert.rejects(() => propEnglishError(NO_C, repo), /must be read in English/, 'the property must FAIL on the mutant');
  const res = await inSpanish(() => NO_C.checkoutRef(repo, 'nope', false));
  assert.match(res.error, /referencia inválida/, 'the control only counts if the mutant really heard Spanish');
});

test('t-736: a branch held by another worktree is still named, with its holder, under es_AR', { skip: SKIP_ES }, async () => {
  const { repo, holder } = cleanRepo();
  const res = await inSpanish(() => GIT.checkoutRef(repo, 'held', false));
  assert.equal(res.ok, false);
  // git itself always reports a worktree path as the real (not 8.3-short) name with forward
  // slashes, even on win32; `holder` is built from the raw os.tmpdir() path, which an NTFS
  // account can hand back in short-name form -- resolve it the same way (t-2154).
  const holderAsGitReportsIt = fs.realpathSync.native(holder).split(path.sep).join('/');
  assert.equal(res.error, `'held' is checked out in another worktree: ${holderAsGitReportsIt}`);
});

test('t-736: LC_ALL=C changes no DATA — every reader returns the same thing with and without it, under es_AR', { skip: SKIP_ES }, async () => {
  const repo = dirtyRepo();
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  const readers = {
    getBranch: (M) => M.getBranch(repo),
    getStatus: (M) => M.getStatus(repo),
    getLog: (M) => M.getLog(repo, 10),
    getLogGraph: (M) => M.getLogGraph(repo, 10),
    getBranches: (M) => M.getBranches(repo),
    getAheadBehind: (M) => M.getAheadBehind(repo),
    isRepo: (M) => M.isRepo(repo),
    getDiff: (M) => M.getDiff(repo, 'año ñ.txt'),
    mainRepoRoot: (M) => M.mainRepoRoot(repo),
    getCommitFiles: (M) => M.getCommitFiles(repo, head),
    getFileAtRev: (M) => M.getFileAtRev(repo, 'HEAD~1', 'año ñ.txt'),
    compareRefs: (M) => M.compareRefs(repo, 'held', 'main', 'three'),
    listWorktrees: (M) => M.listWorktrees(repo)
  };
  for (const [name, read] of Object.entries(readers)) {
    const fixed = await inSpanish(() => read(GIT));
    const bare = await inSpanish(() => read(NO_C));
    assert.ok(!(fixed && typeof fixed === 'object' && 'error' in fixed && !('ok' in fixed)), `${name} errored, so it compared nothing: ${JSON.stringify(fixed)}`);
    assert.deepEqual(fixed, bare, `${name} returned different data with LC_ALL=C`);
  }
  // The fixture really is non-ASCII end to end, so the comparison above had something to lose.
  const st = await inSpanish(() => GIT.getStatus(repo));
  assert.deepEqual(st.untracked, ['nuevo ü.txt']);
  // Both commits land in the same second, so `log --all` may list either first: find by subject, not by position.
  const log = await inSpanish(() => GIT.getLog(repo, 10));
  const second = log.find((c) => c.subject === 'segundo: acción é');
  assert.ok(second, `non-ASCII subject missing from the log: ${JSON.stringify(log.map((c) => c.subject))}`);
  assert.equal(second.author, 'José Ñúñez');
});

// The fix lives in the WRAPPER, and nothing above pins that the wrapper is the only door: Oscar added a function with
// its own spawn('git') and no LC_ALL=C that parsed a message, and this file stayed 5/5 green. Third card in a row with
// that shape. So: git.ts reaches child_process at exactly ONE call site, inside runGit, and that call carries LC_ALL=C.
// Read from the AST, not the text, so a comment cannot satisfy it and an aliased or namespaced import cannot dodge it.
function childProcessDoors(src) {
  const sf = ts.createSourceFile('git.ts', src, ts.ScriptTarget.ES2022, true);
  const names = new Set();   // spawn, or `run` for `execFileSync as run`
  const spaces = new Set();  // cp, for `import * as cp`
  const doors = [];
  const isCp = (m) => ts.isStringLiteral(m) && /^(node:)?child_process$/.test(m.text);
  const enclosing = (n) => {
    for (let p = n.parent; p; p = p.parent) if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.text;
    return '<top level>';
  };
  const visit = (n) => {
    if (ts.isImportDeclaration(n) && isCp(n.moduleSpecifier) && n.importClause) {
      const b = n.importClause.namedBindings;
      if (n.importClause.name) spaces.add(n.importClause.name.text);
      if (b && ts.isNamespaceImport(b)) spaces.add(b.name.text);
      if (b && ts.isNamedImports(b)) for (const e of b.elements) names.add(e.name.text);
    }
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      const viaName = ts.isIdentifier(c) && names.has(c.text);
      const viaSpace = ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && spaces.has(c.expression.text);
      const viaRequire = ts.isIdentifier(c) && c.text === 'require' && n.arguments[0] && isCp(n.arguments[0]);
      // t-738: `await import('node:child_process')` binds no import declaration, so the call on the module it returns
      // was invisible to both checks above. The import() itself is the door, as require() is (Oscar).
      const viaImport = c.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && isCp(n.arguments[0]);
      if (viaName || viaSpace || viaRequire || viaImport) doors.push({ fn: enclosing(n), cLocale: cLocaleEnv(n, sf), text: n.getText(sf) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return doors;
}
function propOneDoor(src) {
  const doors = childProcessDoors(src);
  assert.equal(doors.length, 1, `git.ts must reach child_process through runGit ALONE; found ${doors.length}: ${JSON.stringify(doors)}`);
  assert.equal(doors[0].fn, 'runGit', `the one door must be runGit, found it in ${doors[0].fn}`);
  assert.ok(doors[0].cLocale, `the one door must carry LC_ALL=C: ${doors[0].text}`);
}
/** Does this call hand git a C locale? Read as the child will see it, not as a string: an options object literal
 *  whose `env` is an object literal with a real `LC_ALL: 'C'` property placed AFTER its last spread. Anywhere else the
 *  property is a decoy (t-738, Oscar): `extra: { LC_ALL: 'C' }` is ignored by spawn, and `{ LC_ALL: 'C', ...process.env }`
 *  lets the inherited es_AR win. getText() is not used: it would also match the property inside a comment. */
function cLocaleEnv(call, sf) {
  const name = (p) => p.name && p.name.getText(sf);
  for (const arg of call.arguments) {
    if (!ts.isObjectLiteralExpression(arg)) continue;
    const env = arg.properties.find((p) => ts.isPropertyAssignment(p) && name(p) === 'env');
    if (!env || !ts.isObjectLiteralExpression(env.initializer)) continue;
    const props = env.initializer.properties;
    const lastSpread = props.reduce((i, p, k) => (ts.isSpreadAssignment(p) ? k : i), -1);
    if (props.some((p, k) => k > lastSpread && ts.isPropertyAssignment(p) && name(p) === 'LC_ALL' &&
      ts.isStringLiteral(p.initializer) && p.initializer.text === 'C')) return true;
  }
  return false;
}

const GIT_SRC = fs.readFileSync(GIT_TS, 'utf8');
const withEdit = (from, to) => {
  assert.equal(GIT_SRC.split(from).length - 1, 1, `mutation anchor must match exactly once: ${from.slice(0, 70)}`);
  return GIT_SRC.replace(from, () => to);
};

test('t-736: git.ts reaches child_process at exactly one call site — runGit — and it carries LC_ALL=C', () => {
  propOneDoor(GIT_SRC);
});

test("t-736 CONTROL: Oscar's second door (a new function with its own spawn('git'), no LC_ALL=C) fails the pin", () => {
  const M = GIT_SRC + "\nexport function gitVersion(cwd: string) { return spawn('git', ['--version'], { cwd }); }\n";
  assert.throws(() => propOneDoor(M), /runGit ALONE; found 2/);
});

test('t-736 CONTROL: an aliased or namespaced child_process import cannot dodge the pin, and a comment cannot satisfy it', () => {
  const imp = "import { spawn } from 'node:child_process';";
  const aliased = withEdit(imp, `${imp}\nimport { execFileSync as run } from 'child_process';`) + "\nexport const v = () => run('git', ['--version']);\n";
  assert.throws(() => propOneDoor(aliased), /found 2/);
  const spaced = withEdit(imp, `${imp}\nimport * as cp from 'node:child_process';`) + "\nexport const v = () => cp.spawnSync('git', ['--version']);\n";
  assert.throws(() => propOneDoor(spaced), /found 2/);
  const commentOnly = withEdit("{ cwd, env: { ...process.env, LC_ALL: 'C' } }", "{ cwd } /* LC_ALL: 'C' */");
  assert.throws(() => propOneDoor(commentOnly), /must carry LC_ALL=C/);
});

test("t-738 CONTROL: a dynamic import('node:child_process') is a door too (Oscar's probe)", () => {
  const M = GIT_SRC + "\nexport async function refExists2(cwd: string, ref: string) {\n  const cp = await import('node:child_process');\n  return cp.spawnSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8' });\n}\n";
  assert.throws(() => propOneDoor(M), /runGit ALONE; found 2/);
});

test("t-738 CONTROL: LC_ALL: 'C' outside env, or before env's spread, is a decoy the pin refuses", () => {
  // Both hand git the inherited es_AR. Oscar's decoy-harm run: `extra: { LC_ALL: 'C' }` still prints
  // "referencia inválida". With the property first, `...process.env` overwrites it.
  const FIX = "{ cwd, env: { ...process.env, LC_ALL: 'C' } }";
  assert.throws(() => propOneDoor(withEdit(FIX, "{ cwd, env: { ...process.env }, extra: { LC_ALL: 'C' } }")), /must carry LC_ALL=C/);
  assert.throws(() => propOneDoor(withEdit(FIX, "{ cwd, env: { LC_ALL: 'C', ...process.env } }")), /must carry LC_ALL=C/);
});

test('t-738 CONTROL: the spread-order decoy really does hand git Spanish (the harm, not only the shape)', { skip: SKIP_ES }, async () => {
  const { repo } = cleanRepo();
  const M = loadMutant([[ENV_LINE, "spawn('git', args, { cwd, env: { LC_ALL: 'C', ...process.env } })"]]);
  const res = await inSpanish(() => M.checkoutRef(repo, 'nope', false));
  assert.match(res.error, /referencia inválida/, 'if this ever reads English, the decoy is harmless and the control above is noise');
});

test('t-736 CONTROL: the same comparison DOES see a difference where LC_ALL=C changes something (the error text)', { skip: SKIP_ES }, async () => {
  const { repo } = cleanRepo();
  const fixed = await inSpanish(() => GIT.checkoutRef(repo, 'nope', false));
  const bare = await inSpanish(() => NO_C.checkoutRef(repo, 'nope', false));
  assert.throws(() => assert.deepEqual(fixed, bare), 'deepEqual must be able to fail here, or the data test proves nothing');
});
