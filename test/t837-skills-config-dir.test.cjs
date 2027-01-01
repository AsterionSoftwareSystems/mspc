'use strict';

/**
 * t-837 — skills live inside a Claude config dir, and this app only knew one.
 *
 * THE SAME CLASS AS t-833/t-835, and the third time it has bitten in the same place: a Claude config
 * dir is a ROOT. An agent spawned with `CLAUDE_CONFIG_DIR` pointing at a second account reads its
 * skills from under THAT dir, while this app read, wrote and guarded `~/.claude/skills` — the default
 * account's — for every agent. Three faces, one cause: a cuenta-2 agent's skills were invisible in the
 * catalog, an install for it landed where it would never look, and the uninstall guard refused to
 * remove a skill it could see on screen.
 *
 * MEASURED, NOT REASONED, because "per machine or per profile" was the wrong question. On this
 * machine `~/.claude-alt/skills` exists, created by the CLI beside that profile's own `projects/`,
 * `sessions/`, `settings.json` and `plugins/`. The tool had already answered; the only question left
 * was whether this app agreed with it.
 *
 * WHAT THIS FILE PINS, in the shape t-843 settled on: not the spellings a defect could take, but the
 * whole input space. Each function's relevant input is WHICH config dirs it was handed — none, one,
 * or several — and each case pins the directory actually read, written or accepted. The negative case
 * matters as much as the rest: widening the uninstall guard to see other profiles must not widen it
 * into accepting a path outside every root, which is what it exists to refuse.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src/main/skills.ts');

/**
 * Requires the REAL module, with a `.ts` hook so its own relative imports resolve normally rather
 * than being stubbed. One instance is enough: every path in this module is built from `os.homedir()`
 * at CALL time, so the home a test wants is set around the call, not around the load.
 */
require.extensions['.ts'] = (mod, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: false, esModuleInterop: true
    },
    fileName: filename, reportDiagnostics: true
  });
  if (out.diagnostics?.length) {
    throw new Error(`${path.basename(filename)} does not compile:\n${ts.formatDiagnostics(out.diagnostics, {
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (n) => n, getNewLine: () => '\n'
    })}`);
  }
  mod._compile(out.outputText, filename);
};
const skills = require(SRC);

/**
 * Runs `fn` with `os.homedir()` answering `home`.
 *
 * The restore has to wait for a PROMISE to settle, not for the call to return. A plain
 * `try/finally` around an async function restores the real home the moment the promise is created,
 * so `installSkill` read the wrong home half a turn later — and the test failed for a reason that had
 * nothing to do with the code under test. Same shape as a `defer cancel()` firing before the
 * goroutine it was meant to cover.
 */
function withHome(home, fn) {
  const before = process.env.HOME;
  const beforeProfile = process.env.USERPROFILE;
  const restore = () => {
    if (before === undefined) delete process.env.HOME; else process.env.HOME = before;
    // os.homedir() reads USERPROFILE, not HOME, on win32 (t-2154)
    if (beforeProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = beforeProfile;
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  let out;
  try { out = fn(); } catch (e) { restore(); throw e; }
  if (out && typeof out.then === 'function') return out.finally(restore);
  restore();
  return out;
}
/** Kept so each test reads as "load the module for this home", as the originals did. */
const load = (home) => new Proxy(skills, {
  get: (t, k) => (typeof t[k] === 'function' ? (...a) => withHome(home, () => t[k](...a)) : t[k])
});

/** A skills dir holding one named skill, with the front matter the scanner needs. */
function skill(root, name) {
  const dir = path.join(root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} does a thing\n---\n\nBody.\n`);
  return dir;
}

function temp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't837-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

// ─── Reading: the whole space of "which config dirs" ─────────────────────────

test('no config dirs given: the default home root is read, exactly as before', (t) => {
  const home = temp(t);
  skill(path.join(home, '.claude'), 'alpha');
  const { listLocalSkills } = load(home);
  const names = listLocalSkills({ cwds: [], bundledDir: null }).map((s) => s.name);
  assert.deepEqual(names, ['alpha'], 'omitting configDirs must not change what a single-account install sees');
});

/**
 * J3 (Kelly's gate). "None" had TWO reachable values and I pinned one.
 *
 * The dimension was named correctly — no config dirs, one, several — and then `undefined` and `[]`
 * were treated as the same case. They are not: `knownClaudeConfigDirs()` returns `[]` from its own
 * catch when the config cannot be read, so the empty list is the SHAPE THE ERROR PATH PRODUCES, not a
 * theoretical input. With `skillsRoots` returning `[]` for it, the skills screen loses every user-scope
 * entry and the uninstall guard stops recognising `~/.claude/skills` — silently, because an empty list
 * of roots reads exactly like a machine with no skills installed.
 *
 * The code was already right. What made the hole invisible was being TOLD it was right: "undefined and
 * [] both fall back by construction" is an explanation, and an explanation is not a test.
 */
test('an EMPTY config-dir list is not "no answer": the default root is still read', (t) => {
  const home = temp(t);
  skill(path.join(home, '.claude'), 'alpha');
  const { listLocalSkills } = load(home);
  assert.deepEqual(listLocalSkills({ cwds: [], bundledDir: null, configDirs: [] }).map((s) => s.name),
    ['alpha'], 'an unreadable config must degrade to the default root, not to no roots at all');
});

test('an EMPTY config-dir list still lets the guard recognise the default root', (t) => {
  const home = temp(t);
  const dir = skill(path.join(home, '.claude'), 'gone');
  const { uninstallSkill } = load(home);
  assert.deepEqual(uninstallSkill(dir, { cwds: [], configDirs: [] }), { ok: true },
    'otherwise an unreadable config makes every installed skill unremovable');
  assert.equal(fs.existsSync(dir), false);
});

test('one config dir: THAT profile is read, and the default home is not assumed', (t) => {
  const home = temp(t);
  skill(path.join(home, '.claude'), 'builtin-only');
  const alt = path.join(home, '.claude-alt');
  skill(alt, 'second-account');
  const { listLocalSkills } = load(home);
  const names = listLocalSkills({ cwds: [], bundledDir: null, configDirs: [alt] }).map((s) => s.name);
  assert.deepEqual(names, ['second-account'],
    'asked for one profile, it must read that one — not silently add the default');
});

test('several config dirs: every profile is read, and each skill is found once', (t) => {
  const home = temp(t);
  const builtin = path.join(home, '.claude');
  const alt = path.join(home, '.claude-alt');
  skill(builtin, 'from-one');
  skill(alt, 'from-two');
  const { listLocalSkills } = load(home);
  // The same dir twice is not two sources: dedupe, or a duplicate would read as a shadowed skill.
  const names = listLocalSkills({ cwds: [], bundledDir: null, configDirs: [builtin, alt, builtin] })
    .map((s) => s.name).sort();
  assert.deepEqual(names, ['from-one', 'from-two']);
});

// ─── Installing: the destination follows the profile that asked ──────────────

const IO = {
  getJson: async (url) => (url.includes('/contents/') && !url.includes('SKILL.md')
    ? [{ name: 'SKILL.md', type: 'file', path: 'pack/SKILL.md', size: 40,
         download_url: 'https://raw.example/pack/SKILL.md' }]
    : []),
  getText: async () => '---\nname: pack\ndescription: a packed skill\n---\n\nBody.\n'
};
const URL_ = 'https://github.com/o/r/tree/abc123def456abc123def456abc123def456abcd/pack';

test('a config dir is given: the skill lands under THAT profile', async (t) => {
  const home = temp(t);
  const alt = path.join(home, '.claude-alt');
  const { installSkill } = load(home);
  const res = await installSkill(URL_, 'pack', undefined, IO, alt);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  assert.equal(res.path, path.join(alt, 'skills', 'pack'),
    'installing for a second-account agent must write where that agent reads');
  assert.ok(fs.existsSync(path.join(alt, 'skills', 'pack', 'SKILL.md')));
});

test('no config dir is given: the default home root, exactly as before', async (t) => {
  const home = temp(t);
  const { installSkill } = load(home);
  const res = await installSkill(URL_, 'pack', undefined, IO);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  assert.equal(res.path, path.join(home, '.claude', 'skills', 'pack'));
});

// ─── The uninstall guard: wider for profiles, not wider for everything ──────

test('a path under a non-default profile is removable', (t) => {
  const home = temp(t);
  const alt = path.join(home, '.claude-alt');
  const dir = skill(alt, 'gone');
  const { uninstallSkill } = load(home);
  assert.deepEqual(uninstallSkill(dir, { cwds: [], configDirs: [path.join(home, '.claude'), alt] }),
    { ok: true }, 'the screen showed it, so the guard has to recognise it');
  assert.equal(fs.existsSync(dir), false);
});

test('a path outside EVERY root is still refused — the guard was widened, not opened', (t) => {
  const home = temp(t);
  const outside = path.join(home, 'not-a-skills-dir', 'victim');
  fs.mkdirSync(outside, { recursive: true });
  const { uninstallSkill } = load(home);
  const res = uninstallSkill(outside, { cwds: [], configDirs: [path.join(home, '.claude'), path.join(home, '.claude-alt')] });
  assert.equal(res.ok, false, 'teaching the guard about profiles must not teach it to delete anything');
  assert.equal(fs.existsSync(outside), true, 'and nothing was removed on the refusing path');
});

test('with no config dirs, the guard still recognises the default root', (t) => {
  const home = temp(t);
  const dir = skill(path.join(home, '.claude'), 'legacy');
  const { uninstallSkill } = load(home);
  assert.deepEqual(uninstallSkill(dir, { cwds: [] }), { ok: true },
    'a single-account install must keep working with no configDirs passed');
});

// ─── Collisions: the whole space of "how do two same-named skills relate" ────

/**
 * Found measuring my own fix rather than waiting for the reviewer, and it is NOT mine: two entries at
 * the SAME scope were already being collapsed, with the survivor reporting `shadows: ['project']` —
 * a sentence claiming a thing shadowed itself. Two registered repos each holding `.claude/skills/x`
 * reach it without any of this card's changes. What t-837 did was make the same shape reachable one
 * scope up, where it matters more: a second account's skill with a name cuenta-1 also uses would have
 * stayed invisible, which is the very thing this card exists to fix.
 *
 * Precedence is a claim about which copy ONE agent loads. Entries at equal scope are not in that
 * relation, so both belong in the list.
 */
test('different scopes: the higher one wins and says what it beat', (t) => {
  const home = temp(t);
  const repo = path.join(home, 'repo');
  skill(path.join(home, '.claude'), 'both');
  skill(path.join(repo, '.claude'), 'both');
  const { listLocalSkills } = load(home);
  const out = listLocalSkills({ cwds: [repo], bundledDir: null });
  assert.equal(out.length, 1, 'project over user is real precedence, so one entry');
  assert.equal(out[0].scope, 'project');
  assert.deepEqual(out[0].shadows, ['user'], 'and it names the scope it beat');
});

test('same scope, two profiles: BOTH survive and neither claims to shadow the other', (t) => {
  const home = temp(t);
  const builtin = path.join(home, '.claude');
  const alt = path.join(home, '.claude-alt');
  skill(builtin, 'dup');
  skill(alt, 'dup');
  const { listLocalSkills } = load(home);
  const out = listLocalSkills({ cwds: [], bundledDir: null, configDirs: [builtin, alt] });
  assert.equal(out.length, 2, 'two accounts each with their own copy is not one skill hiding another');
  assert.deepEqual(out.map((s) => s.path).sort(),
    [path.join(builtin, 'skills', 'dup'), path.join(alt, 'skills', 'dup')].sort(),
    'and each entry points at the account it belongs to, which is how the UI tells them apart');
  assert.deepEqual(out.flatMap((s) => s.shadows), [], 'neither beat anything, so neither may say it did');
});

test('same scope, two project dirs: BOTH survive — this one needed no config dirs at all', (t) => {
  const home = temp(t);
  const one = path.join(home, 'repo-one');
  const two = path.join(home, 'repo-two');
  skill(path.join(one, '.claude'), 'shared');
  skill(path.join(two, '.claude'), 'shared');
  const { listLocalSkills } = load(home);
  const out = listLocalSkills({ cwds: [one, two], bundledDir: null });
  assert.equal(out.length, 2, 'the pre-existing face of the same defect');
  assert.deepEqual(out.flatMap((s) => s.shadows), []);
});
