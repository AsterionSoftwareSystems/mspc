'use strict';

/**
 * t-553 (Oscar's finding, t-550) — `ensureClaudePermissionsAccepted`
 * (src/main/config.ts, called on EVERY Claude spawn) used to `catch { s = {} }`
 * on a parse failure and then WRITE that empty object back plus the trust
 * flag — a mid-write read from another `claude` process was enough to trip
 * this and destroy everything else the file held.
 *
 * Fixed: (1) a parse failure is retried a couple of times (the exact
 * transient-race window), then, if it still won't parse, the gate is
 * skipped entirely — the file is left byte-for-byte untouched and the next
 * spawn tries again; (2) a real write merges the new key into what was
 * actually read and lands atomically (tmp file in the same directory +
 * rename), preserving the file's mode; (3) a profile's own
 * `CLAUDE_CONFIG_DIR` is honored instead of always `homedir()`.
 *
 * TESTS ONLY touch temp dirs — `HOME` is redirected to a per-test tmpdir
 * (restored after every test) for the no-profile path, and `configDir` is
 * passed explicitly for the profile path. Nothing under a real `~/.claude*`
 * is ever read, printed, or copied.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// config.ts imports `app` from 'electron' at module scope (for a DIFFERENT,
// unrelated function) — stub it exactly the way harness-home.test.cjs already
// does, so the module loads outside Electron at all.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-config-t553-'));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { getPath: () => userData } }
};

const { ensureClaudePermissionsAccepted } = loadTs('src/main/config.ts');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-home-'));
}

/** Run `fn` with process.env.HOME pointed at `dir`, always restoring the real
 *  value afterward — a global mutation, so every test using it is isolated
 *  by giving each its OWN fresh tmpdir, never sharing one across tests. */
function withHome(dir, fn) {
  const real = process.env.HOME;
  const realProfile = process.env.USERPROFILE;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir; // os.homedir() reads USERPROFILE, not HOME, on win32 (t-2154)
  try { fn(); } finally {
    process.env.HOME = real;
    if (realProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realProfile;
  }
}

// ── fresh install: no files exist yet ───────────────────────────────────────

test('t553: fresh install creates settings.json and .claude.json with exactly the two gates set', () => {
  const home = tmpHome();
  withHome(home, () => {
    ensureClaudePermissionsAccepted('/some/project');
  });
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(settings, { skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true });
  const claudeJson = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
  assert.deepEqual(claudeJson, { projects: { '/some/project': { hasTrustDialogAccepted: true } } });
});

test('t553: with no cwd, only the settings.json gate runs — .claude.json is never created', () => {
  const home = tmpHome();
  withHome(home, () => {
    ensureClaudePermissionsAccepted();
  });
  assert.ok(fs.existsSync(path.join(home, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(home, '.claude.json')));
});

// ── valid existing file: merge, don't replace ───────────────────────────────

test('t553: a valid settings.json keeps every OTHER key — only the two flags are added', () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'settings.json');
  fs.writeFileSync(p, JSON.stringify({ someUnrelatedSetting: 'keep-me', nested: { a: 1 } }), 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.deepEqual(after, {
    someUnrelatedSetting: 'keep-me', nested: { a: 1 },
    skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true
  });
});

test('t553: a valid .claude.json keeps every OTHER project AND top-level key — only this cwd is added', () => {
  const home = tmpHome();
  const p = path.join(home, '.claude.json');
  fs.writeFileSync(p, JSON.stringify({
    someTopLevelKey: 'keep-me',
    projects: { '/other/project': { hasTrustDialogAccepted: true, someProjectSetting: 42 } }
  }), 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted('/new/project'); });
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(after.someTopLevelKey, 'keep-me');
  assert.deepEqual(after.projects['/other/project'], { hasTrustDialogAccepted: true, someProjectSetting: 42 });
  assert.deepEqual(after.projects['/new/project'], { hasTrustDialogAccepted: true });
});

test('t553: a project that already has OTHER fields keeps them when its trust flag is added', () => {
  const home = tmpHome();
  const p = path.join(home, '.claude.json');
  fs.writeFileSync(p, JSON.stringify({ projects: { '/proj': { someHistory: ['a', 'b'] } } }), 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted('/proj'); });
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.deepEqual(after.projects['/proj'], { someHistory: ['a', 'b'], hasTrustDialogAccepted: true });
});

// ── the core fix: a corrupt file is NEVER overwritten ───────────────────────

test('t553: a corrupt settings.json is left BYTE-FOR-BYTE identical — the exact bug this card fixes', () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'settings.json');
  const corrupt = '{ "skipDangerousModePermissionPrompt": true, "unterminated string oops';
  fs.writeFileSync(p, corrupt, 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  assert.equal(fs.readFileSync(p, 'utf8'), corrupt, 'not one byte may change on an unparseable file');
});

test('t553: a corrupt .claude.json is left BYTE-FOR-BYTE identical', () => {
  const home = tmpHome();
  const p = path.join(home, '.claude.json');
  const corrupt = 'not even close to json {{{';
  fs.writeFileSync(p, corrupt, 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted('/proj'); });
  assert.equal(fs.readFileSync(p, 'utf8'), corrupt, 'not one byte may change on an unparseable file');
});

test('t553: a corrupt file leaves no stray tmp file behind either', () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{{{not json', 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  const entries = fs.readdirSync(dir);
  assert.deepEqual(entries, ['settings.json'], 'no .tmp-* residue');
});

test('t553: retries really happen — an unparseable file takes measurably longer than an instant give-up (2 real delays)', () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), 'still not json', 'utf8');
  const start = Date.now();
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  const elapsed = Date.now() - start;
  // 3 attempts, 2 inter-attempt delays of >=15ms each — a give-up-immediately
  // implementation would complete in low single-digit ms.
  assert.ok(elapsed >= 25, `expected at least ~2 retry delays (~30ms), took ${elapsed}ms`);
});

test('t553 NEGATIVE CONTROL: the OLD buggy merge (catch { s = {} }) really would have destroyed the file — proving the fix matters', () => {
  // Reproduces the exact pre-fix logic inline, on the SAME corrupt fixture,
  // to show what would have happened without this card.
  const corrupt = '{ "important": "do-not-lose-me", oops';
  let s = {};
  try { s = JSON.parse(corrupt); } catch { s = {}; } // the old bug
  s.skipDangerousModePermissionPrompt = true;
  s.skipAutoPermissionPrompt = true;
  assert.deepEqual(s, { skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true },
    'sanity: the OLD code path really did lose "important" — this is exactly what t553 prevents');
});

// ── idempotent: already-satisfied files are not rewritten ──────────────────

test('t553: an already-satisfied settings.json is untouched (still correct, but proves no needless rewrite of content)', () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'settings.json');
  const already = { skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true, extra: 'stays' };
  fs.writeFileSync(p, JSON.stringify(already), 'utf8');
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')), already);
});

// ── mode preservation ────────────────────────────────────────────────────────

test('t553: writing preserves the file\'s existing mode instead of resetting it to the process umask default', {
  skip: process.platform === 'win32' ? 'fs.chmodSync is a no-op on NTFS; there is no mode to preserve (t-2154)' : false,
}, () => {
  const home = tmpHome();
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, 'settings.json');
  fs.writeFileSync(p, JSON.stringify({}), 'utf8');
  fs.chmodSync(p, 0o640);
  withHome(home, () => { ensureClaudePermissionsAccepted(); });
  const mode = fs.statSync(p).mode & 0o777;
  assert.equal(mode, 0o640, 'the merge-write must not silently loosen/tighten the file\'s permissions');
});

// ── profile / CLAUDE_CONFIG_DIR routing (t-553 point 3) ─────────────────────

test('t553: a configDir routes BOTH files inside it directly — not nested under a .claude subfolder', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-profile-'));
  ensureClaudePermissionsAccepted('/proj', configDir);
  assert.ok(fs.existsSync(path.join(configDir, 'settings.json')), 'settings.json must sit directly in configDir');
  assert.ok(fs.existsSync(path.join(configDir, '.claude.json')), '.claude.json must sit directly in configDir, not homedir');
  assert.ok(!fs.existsSync(path.join(configDir, '.claude')), 'no nested .claude subfolder is created for a profile');
});

test('t553: a configDir spawn never touches the real/ambient HOME at all', () => {
  const home = tmpHome();
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-profile2-'));
  withHome(home, () => { ensureClaudePermissionsAccepted('/proj', configDir); });
  assert.ok(!fs.existsSync(path.join(home, '.claude')), 'HOME/.claude must not be created when a profile is used');
  assert.ok(!fs.existsSync(path.join(home, '.claude.json')), 'HOME/.claude.json must not be created when a profile is used');
});

test('t553: two different profiles stay completely isolated from each other', () => {
  const profileA = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-profA-'));
  const profileB = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-profB-'));
  ensureClaudePermissionsAccepted('/proj-a', profileA);
  ensureClaudePermissionsAccepted('/proj-b', profileB);
  const a = JSON.parse(fs.readFileSync(path.join(profileA, '.claude.json'), 'utf8'));
  const b = JSON.parse(fs.readFileSync(path.join(profileB, '.claude.json'), 'utf8'));
  assert.ok(a.projects['/proj-a'] && !a.projects['/proj-b'], 'profile A must not see profile B\'s project');
  assert.ok(b.projects['/proj-b'] && !b.projects['/proj-a'], 'profile B must not see profile A\'s project');
});

test('t553: a profile\'s corrupt file is ALSO left untouched — the fix applies to both routing paths equally', () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t553-profile-corrupt-'));
  const p = path.join(configDir, '.claude.json');
  const corrupt = '{{{ garbage';
  fs.writeFileSync(p, corrupt, 'utf8');
  ensureClaudePermissionsAccepted('/proj', configDir);
  assert.equal(fs.readFileSync(p, 'utf8'), corrupt);
});

// ── the real call site actually passes the profile's configDir ─────────────

test('t553: the spawn call site passes claudeAccount?.profile?.configDir — not just opts.cwd', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /ensureClaudePermissionsAccepted\(opts\.cwd, claudeAccount\?\.profile\?\.configDir\)/,
    'a spawn using a profile must route this fix to the profile\'s own dir, not always homedir()');
});
