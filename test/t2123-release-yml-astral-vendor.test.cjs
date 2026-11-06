'use strict';

/**
 * t-2123: release.yml vendors astral-scm at the pin before any build job packages.
 *
 * Before this, the workflow had no vendor step: on a fresh runner node_modules/astral-scm was npm's
 * link to the checked-in stub, and t-2111's check-astral-pin step refused it (CI failed closed, and
 * could not ship). Now one `vendor-astral` job checks ASTRAL out at vendor/astral-scm.pin's commit,
 * vendors it in release mode, asserts K1 (check:astral-pin) and hands that one copy to every build
 * job, which replaces npm's link with it and asserts K1 again before and after packaging.
 *
 * GitHub Actions cannot run here, so this pins the workflow's SHAPE (jobs, needs, step order, the
 * settings each step carries) and RUNS its two inline snippets (the pin read, the link removal)
 * against real files.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..');
const WF = yaml.load(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8'));
const { readAstralPin } = require('../tools/sync-astral-scm.cjs');

const steps = (job) => WF.jobs[job].steps;
const idx = (job, pred, what) => {
  const i = steps(job).findIndex(pred);
  assert.notEqual(i, -1, `${job}: no step ${what}`);
  return i;
};
const runs = (cmd) => (s) => typeof s.run === 'string' && s.run.trim() === cmd;
const uses = (action) => (s) => typeof s.uses === 'string' && s.uses.startsWith(`${action}@`);
const named = (name) => (s) => s.name === name;
const ARTIFACT = 'astral-scm-vendored';

test('t-2123: a vendor-astral job checks ASTRAL out at the pin, vendors in release mode, asserts K1, hands the copy on', () => {
  assert.ok(WF.jobs['vendor-astral'], 'there is a vendor-astral job');
  const job = 'vendor-astral';
  const pinRead = idx(job, named('Read vendor/astral-scm.pin'), 'reading the pin');
  assert.equal(steps(job)[pinRead].id, 'pin');
  const repoSetting = idx(job, named('Require the ASTRAL repository setting'), 'requiring vars.ASTRAL_REPO');
  const checkout = idx(job, (s) => uses('actions/checkout')(s) && s.with && s.with.repository, 'checking ASTRAL out');
  const co = steps(job)[checkout].with;
  assert.equal(co.repository, '${{ vars.ASTRAL_REPO }}');
  assert.equal(co.ref, '${{ steps.pin.outputs.sha }}', 'ASTRAL is checked out at the pinned commit, nothing else');
  assert.equal(co['fetch-depth'], 0, 'full history: the release vendor needs origin/main for its ancestor check');
  assert.equal(co['persist-credentials'], false);
  const install = idx(job, (s) => typeof s.run === 'string' && /^npm install\b/.test(s.run.trim()), 'installing ASTRAL deps');
  assert.equal(steps(job)[install]['working-directory'], co.path);
  assert.match(steps(job)[install].run, /--no-package-lock/, 'the ASTRAL checkout must stay clean, or the vendor refuses it');
  const vendor = idx(job, runs('npm run vendor:astral'), 'vendoring');
  const env = steps(job)[vendor].env || {};
  assert.equal(String(env.MSPC_RELEASE_BUILD), '1', 'release mode: dirty, unmerged, unpinned and missing sources all refuse');
  assert.equal(env.ASTRAL_SRC_DIR, `\${{ github.workspace }}/${co.path}`, 'the vendor reads the checkout made above');
  assert.equal(env.ASTRAL_MAIN_REF, 'origin/main', 'a checkout at a sha has no local main branch');
  const k1 = idx(job, runs('npm run check:astral-pin'), 'K1');
  const upload = idx(job, uses('actions/upload-artifact'), 'uploading the copy');
  const up = steps(job)[upload].with;
  assert.equal(up.name, ARTIFACT);
  assert.equal(up.path, 'node_modules/astral-scm');
  assert.equal(up['if-no-files-found'], 'error');
  assert.ok(pinRead < repoSetting && repoSetting < checkout && checkout < install && install < vendor && vendor < k1 && k1 < upload, 'in this order');
});

test('t-2123: every build job waits for the vendor, swaps npm\'s stub link for the copy, and asserts K1 before and after packaging', () => {
  const needs = [].concat(WF.jobs.build.needs || []);
  assert.ok(needs.includes('vendor-astral'), 'build needs vendor-astral');
  const job = 'build';
  const ci = idx(job, runs('npm ci'), 'npm ci');
  const unlink = idx(job, named("Remove npm's link to the astral-scm stub"), 'removing the stub link');
  const dl = idx(job, uses('actions/download-artifact'), 'downloading the copy');
  assert.equal(steps(job)[dl].with.name, ARTIFACT);
  assert.equal(steps(job)[dl].with.path, 'node_modules/astral-scm');
  const checks = steps(job).map((s, i) => (runs('npm run check:astral-pin')(s) ? i : -1)).filter((i) => i >= 0);
  const pkg = idx(job, named('Package installers'), 'packaging');
  assert.ok(ci < unlink && unlink < dl, 'npm ci, then the link goes, then the copy comes in');
  assert.ok(checks.some((i) => i > dl && i < pkg), 'K1 between the copy and packaging');
  assert.ok(checks.some((i) => i > pkg), 'K1 again after packaging (nothing replaced the copy)');
  assert.ok(!steps(job).some(runs('npm run vendor:astral')), 'build jobs do not vendor (Windows cannot spawn npm without a shell)');
});

test('t-2123: no job sets MSPC_ALLOW_NO_ASTRAL (a release never ships without astral-scm by default)', () => {
  for (const [name, job] of Object.entries(WF.jobs)) {
    for (const s of job.steps) assert.ok(!(s.env && 'MSPC_ALLOW_NO_ASTRAL' in s.env), `${name}: ${s.name || s.uses}`);
    assert.ok(!(job.env && 'MSPC_ALLOW_NO_ASTRAL' in job.env), name);
  }
  assert.ok(!(WF.env && 'MSPC_ALLOW_NO_ASTRAL' in WF.env));
});

test('t-2123: the pin step\'s own script prints readAstralPin()\'s sha into GITHUB_OUTPUT', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2123-out-'));
  try {
    const out = path.join(tmp, 'gh_output');
    fs.writeFileSync(out, '');
    const script = steps('vendor-astral').find(named('Read vendor/astral-scm.pin')).run;
    execFileSync('bash', ['-e', '-c', script], { cwd: ROOT, env: { ...process.env, GITHUB_OUTPUT: out }, stdio: 'pipe' });
    const { sha } = readAstralPin();
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal(fs.readFileSync(out, 'utf8'), `sha=${sha}\n`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('t-2123: the link step removes npm\'s link and leaves the stub it points at untouched (a real directory is removed too)', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2123-link-')));
  try {
    const script = steps('build').find(named("Remove npm's link to the astral-scm stub")).run;
    const stub = path.join(base, 'vendor', 'astral-scm-stub');
    fs.mkdirSync(stub, { recursive: true });
    fs.writeFileSync(path.join(stub, 'index.js'), 'module.exports = { stub: true };\n');
    fs.mkdirSync(path.join(base, 'node_modules'));
    fs.symlinkSync(path.join('..', 'vendor', 'astral-scm-stub'), path.join(base, 'node_modules', 'astral-scm'));
    execFileSync('bash', ['-e', '-c', script], { cwd: base, stdio: 'pipe' });
    assert.equal(fs.existsSync(path.join(base, 'node_modules', 'astral-scm')), false, 'the link is gone');
    assert.equal(fs.readFileSync(path.join(stub, 'index.js'), 'utf8'), 'module.exports = { stub: true };\n', 'the stub is untouched');
    fs.mkdirSync(path.join(base, 'node_modules', 'astral-scm', 'dist'), { recursive: true });
    execFileSync('bash', ['-e', '-c', script], { cwd: base, stdio: 'pipe' });
    assert.equal(fs.existsSync(path.join(base, 'node_modules', 'astral-scm')), false, 'a real directory is removed');
    execFileSync('bash', ['-e', '-c', script], { cwd: base, stdio: 'pipe' }); // nothing there: still succeeds
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
