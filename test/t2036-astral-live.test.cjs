'use strict';

/**
 * t-2036 — "astral con el paquete local → workspace asignado por ASTRAL en repo
 * temporal" (god's own OUTPUT line for this card): the one test in this card that
 * cannot be satisfied with a fixture, because the point is proving the REAL
 * integration with Stanley's actual package (t-2032, ~/Escritorio/ASTRAL) works,
 * not a stand-in that merely matches the contract shape.
 *
 * Why this needs its own loader (`./load-ts-esm.cjs`, not the usual `./load-ts.cjs`):
 * `astral-scm` is pure ESM (`"type": "module"`). `load-ts.cjs` transpiles every
 * file with `module: CommonJS`, under which `ts.transpileModule` rewrites ANY
 * `import()` call into `require()` — and `require()` of a real ESM package throws
 * `ERR_REQUIRE_ESM` (confirmed empirically against the real dist build), where
 * native `import()` succeeds. `load-ts-esm.cjs` transpiles with `module: ESNext`
 * instead, which leaves `import()` completely untouched, so `select.ts`'s own
 * dynamic import of the astral module reaches Node's real loader unmodified.
 *
 * t-2119: WHICH astral-scm is measured follows t-2045's rule (god's t-2107):
 * the copy MSPC SHIPS (vendored, with a VENDORED.json stamp), resolved by
 * `./helpers/astral-shipped.cjs`, no longer ~/Escritorio/ASTRAL/dist. That path
 * hangs off HOME, so under a gate's decoy HOME all three tests used to SKIP silently.
 * With MSPC_TEST_ASTRAL_VENDORED_DIR set they always RUN, and a missing or
 * unstamped dir FAILS. Without it they skip only when this repo's astral-scm
 * is the committed stub, and the skip says how to vendor.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadAsEsm } = require('./load-ts-esm.cjs');

const { resolveShippedAstral, requireShipped } = require('./helpers/astral-shipped.cjs');

const SHIPPED = resolveShippedAstral({ repoRoot: path.join(__dirname, '..') });
const SKIP_REASON = SHIPPED.skip;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

test('t-2036: select(\'astral\', …) against the SHIPPED (vendored) astral-scm resolves to a real AstralBackend and allocates a REAL workspace in a temp repo', { skip: SKIP_REASON }, async () => {
  const ASTRAL_ENTRY = requireShipped(SHIPPED);
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { backend, mode, fallback } = await selectBackend('astral', repo, {
      astralModule: ASTRAL_ENTRY,
      astralStoreDir: storeDir
    });
    assert.equal(backend.id, 'astral', 'the REAL astral-scm package must be the one select() returns');
    assert.equal(mode, 'astral');
    assert.equal(fallback, undefined);

    const ws = await backend.allocateWorkspace(
      { repoPath: repo, isolate: true, slug: 'agent-x' },
      { opId: 'op-live-1', agentId: 'agent-x', actor: 'system' }
    );
    assert.equal(ws.backend, 'astral');
    assert.equal(ws.isolated, true);
    assert.equal(ws.repoPath, repo);
    assert.match(ws.baseCommit, /^[0-9a-f]{40}$/, 'baseCommit must be a real resolved OID');
    assert.ok(fs.existsSync(ws.path), 'ASTRAL must have created a REAL workspace directory on disk');

    const status = await backend.status(ws);
    assert.equal(status.backend, 'astral');
    assert.equal(status.dirty, false, 'a freshly allocated workspace is clean');
  } finally {
    esm.cleanup();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('t-2036: select(\'auto\', …) against the SHIPPED (vendored) astral-scm picks astral too (it IS healthy — no fallback)', { skip: SKIP_REASON }, async () => {
  const ASTRAL_ENTRY = requireShipped(SHIPPED);
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store2-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { backend, fallback } = await selectBackend('auto', repo, {
      astralModule: ASTRAL_ENTRY,
      astralStoreDir: storeDir
    });
    assert.equal(backend.id, 'astral', '\'auto\' must prefer a genuinely healthy astral over git');
    assert.equal(fallback, undefined);
  } finally {
    esm.cleanup();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('t-2036: the SHIPPED (vendored) astral-scm reports contractVersion 1, matching SCM_CONTRACT_VERSION — the two sides have not drifted', { skip: SKIP_REASON }, async () => {
  const ASTRAL_ENTRY = requireShipped(SHIPPED);
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store3-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  const typesEsm = loadAsEsm('src/main/scm/types.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { SCM_CONTRACT_VERSION } = await import(typesEsm.path);
    const { backend } = await selectBackend('astral', repo, { astralModule: ASTRAL_ENTRY, astralStoreDir: storeDir });
    const h = await backend.health(repo);
    assert.equal(h.contractVersion, SCM_CONTRACT_VERSION);
    assert.equal(h.ok, true);
    assert.equal(h.repo.compatible, true);
  } finally {
    esm.cleanup();
    typesEsm.cleanup();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

// ---- t-2119: the resolver itself, executed against fake dirs (no ASTRAL needed). ----

function fakeAstral(root, { stamp = true, dirty = false } = {}) {
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'astral-scm', main: 'dist/index.js' }));
  fs.writeFileSync(path.join(root, 'dist', 'index.js'), 'export {};\n');
  if (stamp) fs.writeFileSync(path.join(root, 'VENDORED.json'), JSON.stringify({ astralSha: 'a'.repeat(40), dirty }));
  return root;
}

test('t-2119: an explicit MSPC_TEST_ASTRAL_VENDORED_DIR never skips; a missing or unstamped dir FAILS requireShipped', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2119-res-'));
  try {
    const missing = resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: path.join(tmp, 'nope') }, naturalDir: () => null });
    assert.equal(missing.skip, false, 'an explicit env must RUN, not skip');
    assert.throws(() => requireShipped(missing), /not a vendored astral-scm/);

    const stub = fakeAstral(path.join(tmp, 'stub'), { stamp: false });
    const unstamped = resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: stub }, naturalDir: () => null });
    assert.equal(unstamped.skip, false);
    assert.throws(() => requireShipped(unstamped), /not a vendored astral-scm/);

    const dirty = resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: fakeAstral(path.join(tmp, 'dirty'), { dirty: true }) }, naturalDir: () => null });
    assert.throws(() => requireShipped(dirty), /DIRTY/);

    for (const astralSha of [undefined, 'a'.repeat(39), 'g'.repeat(40)]) { // missing, short, not hex (Kelly P3)
      const badSha = fakeAstral(path.join(tmp, `sha-${String(astralSha).length}-${String(astralSha)[0]}`));
      fs.writeFileSync(path.join(badSha, 'VENDORED.json'), JSON.stringify({ astralSha, dirty: false }));
      assert.throws(() => requireShipped(resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: badSha }, naturalDir: () => null })), /must name the ASTRAL commit/, `astralSha=${astralSha}`);
    }

    const noEntry = fakeAstral(path.join(tmp, 'noentry'));
    fs.rmSync(path.join(noEntry, 'dist', 'index.js'));
    assert.throws(() => requireShipped(resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: noEntry }, naturalDir: () => null })), /entry .* does not exist/);

    const good = fakeAstral(path.join(tmp, 'good'));
    const ok = resolveShippedAstral({ env: { MSPC_TEST_ASTRAL_VENDORED_DIR: good }, naturalDir: () => fakeAstral(path.join(tmp, 'other')) });
    assert.equal(ok.skip, false);
    assert.equal(requireShipped(ok), path.join(good, 'dist', 'index.js'), 'the explicit dir wins over the natural one');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('t-2119: without the env, the natural astral-scm decides: vendored -> run, the stub or nothing -> skip with a how-to', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2119-res-'));
  try {
    const vendored = fakeAstral(path.join(tmp, 'vendored'));
    const run = resolveShippedAstral({ env: {}, naturalDir: () => vendored });
    assert.equal(run.skip, false);
    assert.equal(requireShipped(run), path.join(vendored, 'dist', 'index.js'));

    const stub = resolveShippedAstral({ env: {}, naturalDir: () => fakeAstral(path.join(tmp, 'stub'), { stamp: false }) });
    assert.match(stub.skip, /not a vendored build .*committed stub.*npm run vendor:astral/);

    const none = resolveShippedAstral({ env: {}, naturalDir: () => null });
    assert.match(none.skip, /not installed.*MSPC_TEST_ASTRAL_VENDORED_DIR/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('t-2119: nothing here resolves ASTRAL through HOME — a different HOME picks the same copy', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2119-home-'));
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const a = resolveShippedAstral({ repoRoot: path.join(__dirname, '..') });
    process.env.HOME = tmp; process.env.USERPROFILE = tmp;
    assert.equal(os.homedir(), tmp, 'the HOME redirect must take before comparing');
    const b = resolveShippedAstral({ repoRoot: path.join(__dirname, '..') });
    assert.deepEqual({ dir: b.dir, entry: b.entry, skip: b.skip }, { dir: a.dir, entry: a.entry, skip: a.skip });
  } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
