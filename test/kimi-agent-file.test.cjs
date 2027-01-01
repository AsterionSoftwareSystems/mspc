'use strict';

/**
 * Handing a Kimi worker a path to its agent file is a CLAIM: "this worker has the
 * protocol". The function used to make that claim whenever the write did not
 * throw, so a file written perfectly and rejected by Kimi's parser took the
 * non-degraded branch — the hive believed it had delivered and the one mechanism
 * built to announce "started WITHOUT the protocol" stayed silent.
 *
 * Two fixes are pinned here, and both are string-and-disk logic that needs no
 * kimi to exercise:
 *   - the description is written with JSON.stringify, because meta.name is
 *     free text and this is YAML: "R&D: analyst" turns the description line into
 *     a nested mapping and "#" starts a comment. The write succeeded and kimi
 *     died at startup — the failure landed on the side with no guard.
 *   - the bytes are read BACK FROM DISK and put through the same fence scan
 *     kimi's own parseFrontmatter does, so a truncated write, a lost fence or an
 *     empty body is caught here instead of at the worker's boot.
 *
 * WHAT THIS CANNOT PROVE, stated rather than implied: that kimi ACCEPTS the file.
 * Their loader is js-yaml plus a zod schema and re-implementing it here would
 * invent a second source of truth for someone else's parser. The half closed is
 * "we wrote something broken and said nothing"; the other half needs a live kimi.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

const PROTOCOL = 'HIVE PROTOCOL\n1. Read your inbox.\n2. Append what you learned to memory.md.\n';

function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-agent-file-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // The hive root must exist before anything logs: appendLog writes
  // <root>/log.jsonl without creating the directory and swallows the ENOENT, so
  // on a floor that was never initialised the refusal lines go nowhere. In the
  // app the root is built long before any agent spawns; this is that state.
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  return { home, hive: new HiveManager(() => home) };
}

const write = (hive, dir, meta, prompt = PROTOCOL) =>
  hive.installKimiAgentFile(dir, { provider: 'kimi', ...meta }, prompt);

const agentFileLogs = (hive) => hive.logTail(200).filter((e) => e.kind === 'agent-file');

test('a normal agent gets a file whose frontmatter survives a read-back', (t) => {
  const { home, hive } = floor(t);
  const out = write(hive, home, { id: 'jim-1', name: 'Jim' });
  assert.ok(out.path, `expected a path, got refusal: ${out.reason}`);

  const raw = fs.readFileSync(out.path, 'utf8');
  const lines = raw.split('\n');
  assert.equal(lines[0], '---', 'opening fence');
  assert.equal(lines[1], 'name: jim-1', 'the name key is the agent id');
  assert.equal(lines[3], '---', 'closing fence');
  assert.match(raw, /HIVE PROTOCOL/, 'and the body is the protocol, not an empty file');
});

test('a display name full of YAML metacharacters is quoted, not pasted', (t) => {
  const { home, hive } = floor(t);
  // "R&D: analyst" makes the description a nested mapping; "#" starts a comment.
  // Both wrote a file that looked fine and died at the worker's startup.
  for (const name of ['R&D: analyst', 'Jim # 2', 'Pam "the closer"', 'back\\slash', 'multi\nline']) {
    const out = write(hive, home, { id: 'agent-x', name });
    assert.ok(out.path, `"${name}" should still produce a file, got: ${out.reason}`);
    const desc = fs.readFileSync(out.path, 'utf8').split('\n').find((l) => l.startsWith('description: '));
    const parsed = JSON.parse(desc.slice('description: '.length));
    assert.ok(parsed.includes(name), `"${name}" must round-trip through the quoting`);
    assert.equal(desc.split('\n').length, 1, 'the description must stay on ONE line');
  }
});

test('an id Kimi cannot parse is refused before anything is written', (t) => {
  const { home, hive } = floor(t);
  for (const id of ['Jim_1', 'JIM', 'jim 1', '-jim', 'jim-', '']) {
    const out = write(hive, home, { id, name: 'Jim' });
    assert.equal(out.path, undefined, `"${id}" must be refused`);
    assert.match(out.reason, /kebab-case/, `"${id}" must say why`);
  }
});

test('an empty protocol body is refused — Kimi requires a non-empty body', (t) => {
  const { home, hive } = floor(t);
  const out = write(hive, home, { id: 'jim-1', name: 'Jim' }, '   \n  \n');
  assert.equal(out.path, undefined);
  assert.match(out.reason, /non-empty/);
});

test('the read-back catches a write that landed empty', (t) => {
  // A symlink to the null device is the negative control: on POSIX, /dev/null accepts the
  // write and always reads back empty. win32's \\.\NUL is a device-namespace path, not a real
  // NTFS reparse target -- a symlink built from it does not resolve the same way (observed:
  // ENOENT opening through it, not an empty read-back), so this control has no win32 form that
  // has been made to work here (t-2154).
  if (process.platform === 'win32') { t.skip('/dev/null has no win32 equivalent that symlinks the same way'); return; }
  const { home, hive } = floor(t);
  // Negative control built into the suite: point the destination at /dev/null so
  // the write SUCCEEDS and the bytes are gone. Nothing throws; only re-reading
  // from disk can notice, which is the whole reason the read-back exists.
  const agentsDir = path.join(home, '.kimi-code', 'agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.symlinkSync('/dev/null', path.join(agentsDir, 'jim-1.md'));

  const out = write(hive, home, { id: 'jim-1', name: 'Jim' });
  assert.equal(out.path, undefined, 'a file that reads back empty is not a delivered protocol');
  assert.match(out.reason, /empty/);
});

test('every refusal leaves a durable line in log.jsonl, not just a return value', (t) => {
  const { home, hive } = floor(t);
  write(hive, home, { id: 'Not_Kebab', name: 'Jim' });
  write(hive, home, { id: 'jim-1', name: 'Jim' }, '');

  const refusals = agentFileLogs(hive).filter((e) => e.ok === false);
  assert.equal(refusals.length, 2, 'both refusals are on the record');
  for (const entry of refusals) {
    assert.equal(entry.provider, 'kimi');
    assert.ok(entry.reason && entry.reason.length > 10, 'with a reason the operator can read tomorrow');
    assert.ok(entry.path, 'and the path it was trying to write');
  }
});
