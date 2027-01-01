'use strict';

/**
 * t-2111: MSPC carries a COMMITTED pin of the ASTRAL sha, and a release build refuses to vendor
 * anything else.
 *
 * Why the card exists (god's decision, after t-2109's measurement turned it up): the vendored
 * package lives in `node_modules/astral-scm`, which is the FIRST line of .gitignore, and its
 * VENDORED.json is written at build time — so "which astral-scm does this release ship?" could
 * only be answered by asking the machine that built it. Nothing in main recorded it: the pin the
 * floor believed was in force, 8a4a5b1, appeared in ZERO tracked files, and no vendor-bump commit
 * had ever existed in main's history. Now `vendor/astral-scm.pin` answers, and
 * MSPC_RELEASE_BUILD=1 refuses a vendor that does not match it.
 *
 * A DELIBERATE NON-CHECK, and the reason it is deliberate: nothing here compares the pin to
 * whatever ~/Escritorio/ASTRAL's main happens to be right now. That tree belongs to another agent
 * and is built on its own schedule, so a test that read it would change verdict with no MSPC
 * commit at all and disagree between two machines — the exact fragility god ruled on for t2045
 * ("measure against the vendored copy, not against the checkout"). This file pins the pin's SHAPE
 * and the parser's behaviour, and the value against the one this card committed. Whether that
 * value is still ASTRAL's main is the vendor step's job, under MSPC_RELEASE_BUILD=1, where git is
 * the authority and the answer is a refusal rather than a red test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const tool = require('../tools/sync-astral-scm.cjs');
const { readAstralPin, checkAstralPin, PIN_FILE } = tool;
const ROOT = path.join(__dirname, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// The sha main pins: ASTRAL 8f2dc66 = t-2136 (reproducible win32 watch.node) on t-2132's 1bc181e (win32 napi host-bound),
// carrying t-2117 and t-2127 (t-2135 bump from 522614a).
const PINNED = '8f2dc660cbd031564aa172f8e407c5a03cc4faa3';

const withPin = (body, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-pin-'));
  const file = path.join(dir, 'astral-scm.pin');
  try {
    if (body !== null) fs.writeFileSync(file, body);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// ------------------------------------------------------------------ the committed file

test('t-2111: the committed pin reads as exactly one full sha — the one this card pinned', () => {
  assert.equal(PIN_FILE, path.join(ROOT, 'vendor', 'astral-scm.pin'));
  const pin = readAstralPin();
  assert.equal(pin.problem, null);
  assert.equal(pin.sha, PINNED);
  assert.match(pin.sha, /^[0-9a-f]{40}$/, 'a full sha: a short one names a commit only until it does not');
});

test('t-2111: the file explains itself and still parses — comments and blanks are dropped', () => {
  const text = src('vendor/astral-scm.pin');
  const lines = text.split('\n');
  assert.ok(lines.filter((l) => l.startsWith('#')).length >= 10, 'the reasoning lives beside the value');
  assert.equal(lines.filter((l) => l.trim() && !l.startsWith('#')).length, 1, 'exactly one value line');
});

// ------------------------------------------------------------------ the parser

test('t-2111: a pin file it cannot read UNAMBIGUOUSLY never resolves to a best guess', () => {
  withPin('# only a comment\n\n   \n', (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null);
    assert.match(p.problem, /no pin in it/);
  });
  withPin(`${PINNED}\n0000000000000000000000000000000000000000\n`, (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null, 'two values must not silently resolve to the first');
    assert.match(p.problem, /2 values in it/);
    assert.match(p.problem, /a pin is exactly one commit/);
  });
  withPin('8f2dc66\n', (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null);
    assert.match(p.problem, /SHORT sha "8f2dc66"/, 'refused BY NAME: this is what a human pastes');
    assert.match(p.problem, /full 40-character sha/);
  });
  withPin('main\n', (f) => assert.match(readAstralPin(f).problem, /not a 40-character sha/));
  withPin('zzz614a053c2714cfa8d780f96c86e32c959901f\n', (f) => assert.match(readAstralPin(f).problem, /not a 40-character sha/));
  withPin(null, (f) => assert.match(readAstralPin(f).problem, /no pin file at/));
});

test('t-2111: the shapes a human actually commits are accepted — CRLF, trailing space, uppercase', () => {
  withPin(`# win editor\r\n${PINNED}   \r\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED));
  withPin(`${PINNED.toUpperCase()}\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'normalised, not refused'));
  withPin(`${PINNED}`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'no trailing newline'));
  withPin(`${PINNED} # the 677 set\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'a trailing comment on the value line'));
});

// ------------------------------------------------------------------ the gate

test('t-2111: a release build REFUSES a vendor that does not match the pin', () => {
  const pin = { sha: PINNED, problem: null };
  const r = checkAstralPin({ pin, vendoredSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', releaseBuild: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /pins ASTRAL 8f2dc660cbd031564aa172f8e407c5a03cc4faa3 but the checkout is at deadbeef/);
  assert.match(r.reason, /Bump the pin in the same commit as the vendor/, 'it says how to fix it, not just that it is wrong');
});

test('t-2111: outside a release build the same mismatch WARNS and proceeds (dev vendoring survives)', () => {
  const pin = { sha: PINNED, problem: null };
  const r = checkAstralPin({ pin, vendoredSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', releaseBuild: false });
  assert.equal(r.ok, true, 'vendoring an unmerged branch for dev is what this script already allows');
  assert.match(r.reason, /does NOT match the pin/, 'but it is never silent about it');
});

test('t-2111: "cannot prove it" never passes a release check — unreadable pin, unreadable checkout', () => {
  const broken = { sha: null, problem: 'no pin file at /nope/astral-scm.pin' };
  assert.equal(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: true }).ok, false);
  assert.match(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: true }).reason, /reproducible from main alone/);
  assert.equal(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: false }).ok, true, 'a dev build still runs');
  const pin = { sha: PINNED, problem: null };
  assert.equal(checkAstralPin({ pin, vendoredSha: null, releaseBuild: true }).ok, false, 'no sha to compare');
  assert.match(checkAstralPin({ pin, vendoredSha: null, releaseBuild: true }).reason, /could not be read/);
});

test('t-2111: a match is silent and ok, and case never decides it', () => {
  const pin = { sha: PINNED, problem: null };
  assert.deepEqual(checkAstralPin({ pin, vendoredSha: PINNED, releaseBuild: true }), { ok: true, reason: null });
  assert.deepEqual(checkAstralPin({ pin, vendoredSha: PINNED.toUpperCase(), releaseBuild: true }), { ok: true, reason: null });
});

// ------------------------------------------------------------------ the wiring (SOURCE CHECKS)

test('t-2111 [source check]: main() consults the pin beside the other provenance gates', () => {
  // Executing main() needs an ASTRAL checkout, npm, tsc and a tarball — the vendor step itself.
  // The decision it makes is tested for real above; this pins that main() asks.
  const t = src('tools/sync-astral-scm.cjs');
  assert.match(t, /const pin = readAstralPin\(\);\n\s+const pinCheck = checkAstralPin\(\{ pin, vendoredSha: astralSha, releaseBuild: RELEASE_BUILD \}\);\n\s+if \(!pinCheck\.ok\) throw new Error/);
  const a = t.indexOf('const { astralSha, dirty } = astralGitState(SRC);');
  assert.ok(a !== -1 && a < t.indexOf('const pin = readAstralPin();'), 'after the sha is known');
  assert.ok(t.indexOf('const pin = readAstralPin();') < t.indexOf('const dest = checkDest('), 'before anything is written');
});

test('t-2111 [source check]: the pin cannot move under the build, and VENDORED.json records it', () => {
  const t = src('tools/sync-astral-scm.cjs');
  assert.match(t, /const pinAfter = readAstralPin\(\);\n\s+if \(pinAfter\.sha !== pin\.sha \|\| pinAfter\.problem !== pin\.problem\) \{/);
  assert.match(t, /pinned: pin\.sha, builtAt/);
});

// ============================================================ P2-1 (Jim): the pin must BIND
//
// Jim's finding: the pin + sync-astral-scm's gate decide only what a VENDOR may produce, and NO
// release path runs the vendor — release.yml has no vendor step, dist/dist:* are build +
// electron-builder, publish-build.sh calls neither. So a release honoured the pin only if a human
// remembered to vendor first; otherwise it packaged whatever node_modules/astral-scm held (the
// checked-in stub on a fresh runner, or a vendor from another sha) and nothing objected. A pin
// nothing checks is a comment. tools/check-astral-pin.cjs is the other half, and it is the cheap
// half on purpose: two files and string compares, so it can run on a CI runner that has never
// heard of ASTRAL — which is exactly where the silent stub release happened.

const pinCheck = require('../tools/check-astral-pin.cjs');
const { readVendoredStamp, checkVendoredStamp } = pinCheck;
const GOOD = { astralSha: PINNED, dirty: false, releaseBuild: true, pinned: PINNED, builtAt: '2026-11-05T06:00:00.000Z' };
const PIN = { sha: PINNED, problem: null };
const withStamp = (body, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-stamp-'));
  try {
    if (body !== null) fs.writeFileSync(path.join(dir, 'VENDORED.json'), body);
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('t-2111 P2-1: a stamp that cannot be read is never a stamp that passes', () => {
  withStamp(null, (d) => assert.match(readVendoredStamp(d).problem, /no vendored astral-scm at .*no VENDORED\.json/));
  withStamp('{not json', (d) => assert.match(readVendoredStamp(d).problem, /not readable JSON/));
  withStamp('null', (d) => assert.match(readVendoredStamp(d).problem, /not a JSON object/));
  withStamp(JSON.stringify(GOOD), (d) => assert.deepEqual(readVendoredStamp(d).stamp, GOOD));
});

test('t-2111 P2-1: the packaged copy matching the pin, from a clean release vendor, is the only pass', () => {
  assert.deepEqual(checkVendoredStamp({ pin: PIN, stamp: GOOD, problem: null }), { ok: true, reason: null });
  // Case never decides it, on either field.
  assert.equal(checkVendoredStamp({ pin: PIN, stamp: { ...GOOD, astralSha: PINNED.toUpperCase(), pinned: PINNED.toUpperCase() }, problem: null }).ok, true);
});

test('t-2111 P2-1: no vendor at all — refused by default, allowed only by SAYING so', () => {
  const problem = 'no vendored astral-scm at /x (no VENDORED.json)';
  const refused = checkVendoredStamp({ pin: PIN, stamp: null, problem });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /MSPC_RELEASE_BUILD=1 npm run vendor:astral/, 'it names the command, not just the problem');
  const allowed = checkVendoredStamp({ pin: PIN, stamp: null, problem, allowNoAstral: true });
  assert.equal(allowed.ok, true, "MSPC genuinely ships without astral-scm — mode:'git' is unaffected");
  assert.match(allowed.reason, /SHIPPING WITHOUT astral-scm on purpose/, 'but never silently');
});

test('t-2111 P2-1: a WRONG vendor is refused whatever the flags say', () => {
  // The escape hatch covers a MISSING vendor only. There is no combination of switches that means
  // "ship an astral-scm main does not record" — the same posture as ASTRAL_ALLOW_DIRTY being
  // disabled under MSPC_RELEASE_BUILD.
  for (const stamp of [
    { ...GOOD, releaseBuild: false },
    { ...GOOD, releaseBuild: undefined },
    { ...GOOD, dirty: true },
    { ...GOOD, astralSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }
  ]) {
    assert.equal(checkVendoredStamp({ pin: PIN, stamp, problem: null, allowNoAstral: true }).ok, false,
      `must refuse ${JSON.stringify(stamp).slice(0, 60)} even with MSPC_ALLOW_NO_ASTRAL=1`);
  }
});

test('t-2111 P2-1: each refusal says which condition failed, not just "no"', () => {
  assert.match(checkVendoredStamp({ pin: PIN, stamp: { ...GOOD, releaseBuild: false }, problem: null }).reason,
    /NOT produced by a release build \(releaseBuild: false\)/);
  assert.match(checkVendoredStamp({ pin: PIN, stamp: { ...GOOD, dirty: true }, problem: null }).reason,
    /DIRTY ASTRAL checkout \(dirty: true\)/);
  assert.match(checkVendoredStamp({ pin: PIN, stamp: { ...GOOD, astralSha: 'f'.repeat(40) }, problem: null }).reason,
    /is ASTRAL f{40}, but vendor\/astral-scm\.pin pins 8f2dc66/);
  assert.match(checkVendoredStamp({ pin: { sha: null, problem: 'no pin file at /x' }, stamp: GOOD, problem: null }).reason,
    /cannot be packaged against a pin that cannot be read/);
});

// ============================================================ P2-2 (Jim): stamp vs pin
//
// Jim asked that the gate tie the copy UNDER TEST to the pin, naming t2045's `requireShipped`.
// That helper and MSPC_TEST_ASTRAL_VENDORED_DIR do not exist at 62357c94a — `git grep` finds
// neither — so they are in Stanley's unlanded t-2107. The comparison he wants is therefore
// implemented here, as one exported pure function, so that when t-2107 lands its helper calls THIS
// rather than growing a second copy of the same rule. Reported to god and Jim as a stacking note.
test('t-2111 P2-2: a copy vendored from ANOTHER sha cannot "pass" — the stamp is tied to the pin', () => {
  const other = { ...GOOD, astralSha: '8a4a5b1'.padEnd(40, '0'), pinned: '8a4a5b1'.padEnd(40, '0') };
  const r = checkVendoredStamp({ pin: PIN, stamp: other, problem: null });
  assert.equal(r.ok, false, 'measuring a gate against an unpinned copy measures what does not ship');
  assert.match(r.reason, /Re-vendor at the pinned commit/);
});

test('t-2111 P2-2: a stale copy with a fresh-looking stamp — `pinned` disagrees with the pin', () => {
  // The vendor was clean, release-built and matched the pin OF ITS DAY; the pin then moved. Only
  // the `pinned` field this card added can tell that apart from a current copy.
  const stale = { ...GOOD, pinned: 'a'.repeat(40) };
  const r = checkVendoredStamp({ pin: PIN, stamp: stale, problem: null });
  assert.equal(r.ok, false);
  assert.match(r.reason, /the pin moved after this vendor, so this is a stale copy with a fresh-looking stamp/);
  // An OLDER artifact with no `pinned` field at all is judged on the other three rules, not refused
  // for a field that did not exist when it was made.
  const { pinned, ...noPinned } = GOOD;
  assert.equal(checkVendoredStamp({ pin: PIN, stamp: noPinned, problem: null }).ok, true);
});

// ============================================================ the wiring (SOURCE CHECKS)

test('t-2111 [source check]: EVERY release path runs the check — all four dist scripts, the workflow, the publisher', () => {
  const pkg = JSON.parse(src('package.json'));
  assert.equal(pkg.scripts['check:astral-pin'], 'node tools/check-astral-pin.cjs');
  for (const s of ['dist', 'dist:mac', 'dist:win', 'dist:linux']) {
    assert.ok(pkg.scripts[s].startsWith('npm run check:astral-pin && '), `${s} must check first: ${pkg.scripts[s]}`);
  }
  // Each script names it explicitly rather than relying on an npm `predist` lifecycle hook, which
  // fires for `dist` but NOT for `dist:linux` — the one a release actually runs.
  assert.ok(!Object.keys(pkg.scripts).includes('predist'), 'no lifecycle hook that would cover only `dist`');
  const wf = src('.github/workflows/release.yml');
  assert.match(wf, /- name: Check the vendored astral-scm against vendor\/astral-scm\.pin\n\s+run: npm run check:astral-pin/);
  assert.ok(wf.indexOf('check:astral-pin') < wf.indexOf('run: npx electron-builder'), 'before anything is packaged');
  const pb = src('tools/publish-build.sh');
  assert.match(pb, /node "\$ROOT_DIR\/tools\/check-astral-pin\.cjs" \|\| die/);
  assert.ok(pb.indexOf('check-astral-pin.cjs') < pb.indexOf('mkdir -p -- "$PUBLISH_DIR"'), 'refuse before staging');
});

test('t-2111 [source check]: the pin header tells you to bump it in the order that can actually work', () => {
  const pin = src('vendor/astral-scm.pin');
  assert.match(pin, /change the line below FIRST, then run the vendor/);
  assert.match(pin, /a release vendor reads this file and refuses the mismatch/, 'and why the other order cannot work');
});

test('t-2111: ASTRAL_PIN_FILE really does redirect the pin — the mechanism t2056 now depends on', () => {
  // Executed rather than assumed, because t2056's release-mode tests cannot run without it: they
  // vendor FIXTURE repos, whose shas can never equal this repo's real pin. The module reads the
  // variable once, at load, so this re-requires it with the env set.
  const other = '0123456789abcdef0123456789abcdef01234567';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-envpin-'));
  const file = path.join(dir, 'fixture.pin');
  fs.writeFileSync(file, `# fixture\n${other}\n`);
  const key = require.resolve('../tools/sync-astral-scm.cjs');
  const saved = process.env.ASTRAL_PIN_FILE;
  try {
    process.env.ASTRAL_PIN_FILE = file;
    delete require.cache[key];
    const reloaded = require('../tools/sync-astral-scm.cjs');
    assert.equal(reloaded.PIN_FILE, file);
    assert.equal(reloaded.readAstralPin().sha, other, 'the override is read, not the committed pin');
  } finally {
    if (saved === undefined) delete process.env.ASTRAL_PIN_FILE; else process.env.ASTRAL_PIN_FILE = saved;
    delete require.cache[key];
    require('../tools/sync-astral-scm.cjs');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // And with the env clear again, the committed pin is what answers.
  assert.equal(require('../tools/sync-astral-scm.cjs').readAstralPin().sha, PINNED);
});

// ---------------------------------------------- P2-2, landed on a34c9951d: the gate's own copy

test('t-2111 P2-2: requireRelease splits the two questions — which commit, vs was it a release vendor', () => {
  // A TEST measuring the shipped copy asks the narrow question: is this the commit main pins? A
  // dev or gate vendor run without MSPC_RELEASE_BUILD=1 is still the right copy to measure, and
  // demanding releaseBuild there would fail the gate for a reason unrelated to what it measures.
  const devVendor = { astralSha: PINNED, dirty: false, releaseBuild: false };
  assert.deepEqual(checkVendoredStamp({ pin: PIN, stamp: devVendor, problem: null, requireRelease: false }),
    { ok: true, reason: null }, 'the gate may measure a non-release vendor of the pinned commit');
  assert.equal(checkVendoredStamp({ pin: PIN, stamp: devVendor, problem: null }).ok, false,
    'packaging keeps the strict answer: releaseBuild:true is the only proof the gates ran on this copy');
  // What requireRelease:false must NOT relax: the pin itself, and a dirty provenance.
  assert.equal(checkVendoredStamp({ pin: PIN, stamp: { ...devVendor, astralSha: 'f'.repeat(40) }, problem: null, requireRelease: false }).ok, false);
  assert.equal(checkVendoredStamp({ pin: PIN, stamp: { ...devVendor, dirty: true }, problem: null, requireRelease: false }).ok, false);
});

test('t-2111 [source check]: t2045 requireShipped() compares the copy under test with the pin', () => {
  const t = src('test/t2045-quarantine.test.cjs');
  assert.match(t, /const \{ readAstralPin \} = require\('\.\.\/tools\/sync-astral-scm\.cjs'\);/);
  assert.match(t, /const \{ checkVendoredStamp \} = require\('\.\.\/tools\/check-astral-pin\.cjs'\);/);
  const a = t.indexOf('function requireShipped()');
  const body = t.slice(a, t.indexOf('\n}', a));
  assert.match(body, /checkVendoredStamp\(\{ pin: readAstralPin\(\), stamp: SHIPPED\.stamp, problem: null, requireRelease: false \}\)/);
  assert.match(body, /is not the one main pins/);
  // It must come AFTER the shape checks: a missing stamp should fail as "not a vendored copy",
  // not as a pin mismatch against undefined.
  assert.ok(body.indexOf('assert.ok(SHIPPED.stamp') < body.indexOf('checkVendoredStamp'));
});

// ---- The wiring, EXECUTED. The gate's own measurement taught this: my coverage of
// publish-build.sh was `src('tools/publish-build.sh')`, which reads the file and finds the line.
// It cannot discover what the line DOES when the script runs — and what it did was refuse all
// eight of t908's cases, because that harness has no vendored astral-scm. A wiring no test
// executes is a comment, the same defect as a check that cannot go red. So: run the script. ----

const PUBLISH_SH = path.join(ROOT, 'tools', 'publish-build.sh');

const vendorDirWithStamp = (stamp) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-dest-'));
  fs.writeFileSync(path.join(dir, 'VENDORED.json'), `${JSON.stringify(stamp, null, 2)}\n`);
  return dir;
};

// MSPC_ALLOW_NO_ASTRAL is cleared on purpose in both cases: the hatch covers a MISSING vendor and
// must never excuse a WRONG one, so leaving it set would hide the very thing being measured.
const runPublish = (dest) => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-dist-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-out-'));
  const r = spawnSync('bash', [PUBLISH_SH], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, MSPC_ALLOW_NO_ASTRAL: '', MSPC_DIST_DIR: dist, MSPC_RELEASE_OUT: out, ASTRAL_VENDOR_DEST_DIR: dest }
  });
  return { r, out, text: `${r.stdout || ''}${r.stderr || ''}` };
};

test('t-2111 (Jim P2-1, EXECUTED): publish-build.sh REFUSES a build whose vendored astral-scm is not the pin, and stages NOTHING', () => {
  const dest = vendorDirWithStamp({ astralSha: 'a'.repeat(40), dirty: false, releaseBuild: true });
  const { r, out, text } = runPublish(dest);
  assert.notEqual(r.status, 0, 'a release that does not match the pin must not publish');
  assert.match(text, /does not match vendor\/astral-scm\.pin/);
  // The point of Jim's P2-1 is WHERE the check runs. If it refused after staging, the shelf would
  // already be dirty, so the empty destination is the assertion that carries the requirement.
  assert.deepEqual(fs.readdirSync(out), [], 'nothing may be staged before the pin is accepted');
});

test('t-2111 (control, EXECUTED): with a stamp that MATCHES the pin the script gets past the pin check and fails on the artifacts instead', {
  // publish-build.sh runs under bash on every OS this suite targets, but once it gets past the
  // early sha-string comparison (the refusal test above) it starts checking real dist-dir paths,
  // and those paths are native Windows ones (MSPC_DIST_DIR etc. come from path.join on win32) --
  // not the POSIX-style paths the script's own file tests expect. Same bash/POSIX-path family as
  // t908's whole-file skip, just reached one step later here (t-2154).
  skip: process.platform === 'win32' && 'publish-build.sh mishandles native win32 paths past the pin check'
}, () => {
  const dest = vendorDirWithStamp({ astralSha: PINNED, dirty: false, releaseBuild: true, pinned: PINNED });
  const { r, text } = runPublish(dest);
  assert.notEqual(r.status, 0, 'it still fails — the temp dist dir has no artifacts');
  // Without this control the refusal test above would pass even if the script refused EVERY build
  // for some unrelated reason. The message proves the pin check accepted and something later stopped it.
  assert.doesNotMatch(text, /does not match vendor\/astral-scm\.pin/);
  assert.match(text, /required release artifact is missing/);
});
