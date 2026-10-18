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
 * Skipped (not failed) when ~/Escritorio/ASTRAL hasn't been built on this machine
 * — this test is inherently about a sibling repo, not something CI can assume.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadAsEsm } = require('./load-ts-esm.cjs');

const ASTRAL_DIST = path.join(os.homedir(), 'Escritorio', 'ASTRAL', 'dist', 'index.js');
const HAS_ASTRAL = fs.existsSync(ASTRAL_DIST);
const SKIP_REASON = HAS_ASTRAL ? false : `~/Escritorio/ASTRAL/dist/index.js not found — build it first (cd ~/Escritorio/ASTRAL && npm run build)`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

test('t-2036: select(\'astral\', …) against the REAL local astral-scm package resolves to a real AstralBackend and allocates a REAL workspace in a temp repo', { skip: SKIP_REASON }, async () => {
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { backend, mode, fallback } = await selectBackend('astral', repo, {
      astralModule: ASTRAL_DIST,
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

test('t-2036: select(\'auto\', …) against the REAL local astral-scm package picks astral too (it IS healthy — no fallback)', { skip: SKIP_REASON }, async () => {
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store2-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { backend, fallback } = await selectBackend('auto', repo, {
      astralModule: ASTRAL_DIST,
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

test('t-2036: the REAL astral-scm package reports contractVersion 1, matching SCM_CONTRACT_VERSION — the two sides have not drifted', { skip: SKIP_REASON }, async () => {
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2036-astral-store3-'));
  const esm = loadAsEsm('src/main/scm/select.ts');
  const typesEsm = loadAsEsm('src/main/scm/types.ts');
  try {
    const { selectBackend } = await import(esm.path);
    const { SCM_CONTRACT_VERSION } = await import(typesEsm.path);
    const { backend } = await selectBackend('astral', repo, { astralModule: ASTRAL_DIST, astralStoreDir: storeDir });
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
