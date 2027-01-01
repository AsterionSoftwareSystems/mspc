'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// publish-build.sh is a bash script built around /bin/sh + the real `mv` — there is no
// Windows equivalent to run it against, and the very first line below (resolving the
// real `mv`) throws at module-load time on win32 before any test even registers,
// taking the whole file down with a bare "test failed" (t-2154).
if (process.platform === 'win32') {
  test('t908: publish-build.sh is a bash/POSIX release script, not applicable on win32', { skip: 'bash/mv are POSIX-only; this script never runs on Windows (t-2154)' }, () => {});
  return;
}

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'tools', 'publish-build.sh');
const VERSION = require(path.join(ROOT, 'package.json')).version;
const NAMES = [
  `MSPC-${VERSION}-linux-x86_64.AppImage`,
  `MSPC-${VERSION}-win-x64-setup.exe`,
  `MSPC-${VERSION}-win-x64-portable.exe`,
];
const REAL_MV = spawnSync('/bin/sh', ['-c', 'command -v mv'], { encoding: 'utf8' }).stdout.trim();
assert.match(REAL_MV, /^\//, `could not resolve the real mv: ${REAL_MV}`);

function fixture(t, omitted = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't908-publish-'));
  const dist = path.join(root, 'dist');
  const out = path.join(root, 'hive-build');
  fs.mkdirSync(dist);
  for (const name of NAMES) {
    if (name === omitted) continue;
    fs.writeFileSync(path.join(dist, name), `bytes for ${name}\n`);
    if (name.endsWith('.AppImage')) fs.chmodSync(path.join(dist, name), 0o755);
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dist, out };
}

function publish({ dist, out }, extraEnv = {}) {
  return spawnSync('bash', [SCRIPT], {
    cwd: ROOT,
    encoding: 'utf8',
    // t-2111: publish-build.sh now refuses, before staging anything, a release whose vendored
    // astral-scm is not the commit vendor/astral-scm.pin names (Jim's P2-1 — publishing to the
    // hive shelf is the last point where a wrong astral-scm stops being recoverable). This
    // harness stages SYNTHETIC artifacts and carries no ASTRAL backend at all, which is exactly
    // the ABSENT case MSPC_ALLOW_NO_ASTRAL is for. It is a DEFAULT and sits before ...extraEnv, so
    // any test can still drive the refusal — t2111-astral-pin.test.cjs does, in both directions.
    env: { ...process.env, MSPC_ALLOW_NO_ASTRAL: '1', MSPC_DIST_DIR: dist, MSPC_RELEASE_OUT: out, ...extraEnv },
  });
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('publishes the complete three-artifact release with verified sidecars and modes', (t) => {
  const f = fixture(t);
  const result = publish(f);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, new RegExp(`Published MSPC ${VERSION.replaceAll('.', '\\.')}`));

  for (const name of NAMES) {
    const source = fs.readFileSync(path.join(f.dist, name));
    const expectedSidecar = `${digest(source)}  ${name}\n`;
    assert.deepEqual(fs.readFileSync(path.join(f.out, name)), source);
    assert.equal(fs.readFileSync(path.join(f.dist, `${name}.sha256`), 'utf8'), expectedSidecar);
    assert.equal(fs.readFileSync(path.join(f.out, `${name}.sha256`), 'utf8'), expectedSidecar);
    assert.equal((result.stdout.match(new RegExp(`${name.replaceAll('.', '\\.')}: OK`, 'g')) ?? []).length, 2,
      `${name} must be checked once in dist and once after the copy:\n${result.stdout}`);
  }
  assert.notEqual(fs.statSync(path.join(f.out, NAMES[0])).mode & 0o111, 0, 'AppImage executable mode survives');
  assert.deepEqual(fs.readdirSync(f.out).sort(), NAMES.flatMap((name) => [name, `${name}.sha256`]).sort());
});

test('verification output stays stable when the caller uses a Spanish locale', (t) => {
  const f = fixture(t);
  const result = publish(f, { LANG: 'es_AR.UTF-8', LC_ALL: '' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /La suma coincide/);
  for (const name of NAMES) {
    assert.equal((result.stdout.match(new RegExp(`${name.replaceAll('.', '\\.')}: OK`, 'g')) ?? []).length, 2,
      `${name} must have stable C-locale verification output for dist and shelf:\n${result.stdout}`);
  }
});

test('a present stale sidecar fails closed before the destination is created', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.dist, `${NAMES[0]}.sha256`), `${'0'.repeat(64)}  ${NAMES[0]}\n`);
  const result = publish(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sidecar does not exactly match/);
  assert.equal(fs.existsSync(f.out), false);
});

test('a dangling sidecar symlink is refused without writing through it', (t) => {
  const f = fixture(t);
  const outside = path.join(f.root, 'outside.sha256');
  fs.symlinkSync(outside, path.join(f.dist, `${NAMES[0]}.sha256`));
  const result = publish(f);
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(outside), false, 'redirection must not create the symlink target');
  assert.match(result.stderr, /refusing checksum sidecar symlink/);
  assert.equal(fs.existsSync(f.out), false);
});

test('an incomplete platform set cannot publish a partial release', (t) => {
  const missing = NAMES[2];
  const f = fixture(t, missing);
  const result = publish(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, new RegExp(`required release artifact is missing: .*${missing.replaceAll('.', '\\.')}`));
  assert.equal(fs.existsSync(f.out), false);
});

test('rerunning cannot overwrite an existing published release', (t) => {
  const f = fixture(t);
  assert.equal(publish(f).status, 0);
  const before = fs.readFileSync(path.join(f.out, NAMES[1]));
  const result = publish(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing to overwrite existing release file/);
  assert.deepEqual(fs.readFileSync(path.join(f.out, NAMES[1])), before);
  assert.equal(fs.readdirSync(f.out).some((name) => name.startsWith('.mspc-')), false);
});

test('a directory raced into the final artifact pathname cannot become a false-success container', (t) => {
  const f = fixture(t);
  const racePath = path.join(f.out, NAMES[0]);
  const fakeBin = path.join(f.root, 'bin');
  fs.mkdirSync(fakeBin);
  const wrapper = path.join(fakeBin, 'mv');
  fs.writeFileSync(wrapper, [
    '#!/usr/bin/env bash',
    'set -e',
    'mkdir -p -- "$T908_RACE_PATH"',
    'exec "$T908_REAL_MV" "$@"',
    '',
  ].join('\n'));
  fs.chmodSync(wrapper, 0o755);

  const result = publish(f, {
    PATH: `${fakeBin}:${process.env.PATH}`,
    T908_RACE_PATH: racePath,
    T908_REAL_MV: REAL_MV,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /destination appeared during publish/);
  assert.equal(fs.statSync(racePath).isDirectory(), true, 'the competing directory remains owned by its creator');
  assert.deepEqual(fs.readdirSync(racePath), [], 'the artifact must not be moved inside the raced directory');
  assert.deepEqual(fs.readdirSync(f.out), [NAMES[0]], 'no other release file may become visible');
});

test('an intermediate false-success move aborts and restores the shelf byte-for-byte', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.out);
  const sentinel = path.join(f.out, 'existing-release.txt');
  fs.writeFileSync(sentinel, 'shelf bytes that predate this publish\n');
  fs.chmodSync(sentinel, 0o640);
  const before = {
    entries: fs.readdirSync(f.out),
    bytes: fs.readFileSync(sentinel),
    mode: fs.statSync(sentinel).mode & 0o777,
  };

  const fakeBin = path.join(f.root, 'bin');
  const countFile = path.join(f.root, 'mv-count');
  fs.mkdirSync(fakeBin);
  const wrapper = path.join(fakeBin, 'mv');
  fs.writeFileSync(wrapper, [
    '#!/usr/bin/env bash',
    'set -eu',
    'count=0',
    '[ ! -f "$T929_MV_COUNT" ] || count=$(cat -- "$T929_MV_COUNT")',
    'count=$((count + 1))',
    'printf "%s\\n" "$count" > "$T929_MV_COUNT"',
    'if [ "$count" -eq 2 ]; then exit 0; fi',
    'exec "$T929_REAL_MV" "$@"',
    '',
  ].join('\n'));
  fs.chmodSync(wrapper, 0o755);

  const result = publish(f, {
    PATH: `${fakeBin}:${process.env.PATH}`,
    T929_MV_COUNT: countFile,
    T929_REAL_MV: REAL_MV,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /destination appeared during publish/);
  assert.equal(fs.readFileSync(countFile, 'utf8'), '2\n', 'the simulated failure happens after one visible move');
  assert.deepEqual(fs.readdirSync(f.out), before.entries, 'rollback must restore the exact shelf entry set');
  assert.deepEqual(fs.readFileSync(sentinel), before.bytes, 'rollback must not alter pre-existing bytes');
  assert.equal(fs.statSync(sentinel).mode & 0o777, before.mode, 'rollback must not alter pre-existing modes');
});

test('package script and release checklist make the post-dist destination explicit', () => {
  const pkg = require(path.join(ROOT, 'package.json'));
  const checklist = fs.readFileSync(path.join(ROOT, 'RELEASE-CHECKLIST.md'), 'utf8');
  assert.equal(pkg.scripts['dist:publish'], 'bash tools/publish-build.sh');
  assert.match(checklist, /npm run dist:linux/);
  assert.match(checklist, /npm run dist:win/);
  assert.match(checklist, /npm run dist:publish/);
  assert.match(checklist, /\/home\/neindev8\/HarnessAgents\/hive\/build\//);
  assert.match(checklist, /neither changes nor authorizes the cut\/land decision/);
});
