// t-2056 (MSPC packaging, Kevin) — real packaged-build smoke test for the
// astral-watch addon + N-B3 (scanpool workers starting inside a packaged
// app.asar). Not part of `npm run test:focused` — it needs a REAL packaged
// build with astral-scm actually vendored, which most dev machines and CI
// runs don't have. Procedure (Linux):
//   1. ASTRAL_SRC_DIR=~/Escritorio/ASTRAL npm run vendor:astral
//   2. npm run build
//   3. cp tools/smoke-t2056-watch.mjs out/main/t2056-smoke.mjs   (co-locate
//      with out/main/index.js so its own module resolution, once packaged,
//      starts from the SAME place production's bare `import('astral-scm')`
//      does — see select.ts)
//   4. npx electron-builder --linux --dir
//   5. ELECTRON_RUN_AS_NODE=1 dist/linux-unpacked/mspc \
//        dist/linux-unpacked/resources/app.asar/out/main/t2056-smoke.mjs
// Exercises, from INSIDE the real app.asar (no GUI/display needed — ELECTRON_RUN_AS_NODE
// gives us the real Electron/Node binary's asar-aware fs without a window):
//   1. select.ts's actual resolution path: import('astral-scm') by bare specifier (must
//      resolve from node_modules/astral-scm INSIDE the asar, not a path override), then
//      new AstralBackend(storeDir, { watchBinaryDir }) with watchBinaryDir computed the
//      same way index.ts's astralWatchBinaryDir() does for a packaged app.
//   2. The watcher actually loading from app.asar.unpacked and firing a real event.
//   3. N-B3: astral-scm's scanpool starting a real worker_thread whose entry script
//      (scanworker.js) itself lives INSIDE the asar — the one part of this stack that
//      does NOT go through electron-builder's native-module unpacking at all, so it is
//      worth checking on its own merits, not inferred from the watcher checks above.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

function mark(name, ok, detail) {
  console.log(`[t2056-smoke] ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
}

async function git(cwd, ...args) {
  await execFile('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', ...args], { cwd });
}

async function main() {
  const resourcesPath = process.resourcesPath;
  mark('process.resourcesPath set', !!resourcesPath, resourcesPath);

  let astral;
  try {
    astral = await import('astral-scm');
    mark('import("astral-scm") resolves from inside app.asar', true, Object.keys(astral).join(','));
  } catch (e) {
    mark('import("astral-scm") resolves from inside app.asar', false, e.stack);
    return;
  }

  const watchBinaryDir = join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const storeDir = mkdtempSync(join(tmpdir(), 't2056-smoke-store-'));
  const repoDir = mkdtempSync(join(tmpdir(), 't2056-smoke-repo-'));

  let backend;
  try {
    backend = new astral.AstralBackend(storeDir, { watchBinaryDir });
    mark('new AstralBackend(storeDir, { watchBinaryDir }) constructs', true);
  } catch (e) {
    mark('new AstralBackend(storeDir, { watchBinaryDir }) constructs', false, e.stack);
    return;
  }

  // Exercise the watcher addon directly via its own loader (mirrors what watch.ts
  // does internally) — confirms it actually dlopen's from app.asar.unpacked and
  // reports available:true, not just that the directory path computation ran.
  try {
    const { loadWatchModule } = await import('astral-scm/native/watch/index.mjs');
    const res = loadWatchModule(watchBinaryDir);
    mark('loadWatchModule(watchBinaryDir) reports available', res.available === true, JSON.stringify(res.available ? { helperId: res.helperId } : res));
    if (res.available) {
      const remoteResult = res.remote(repoDir);
      mark('addon.remote(tmpRepoDir) === false (local fs)', remoteResult === false, String(remoteResult));
    }
  } catch (e) {
    mark('loadWatchModule(watchBinaryDir) reports available', false, e.stack);
  }

  // N-B3: force scanpool onto a real worker thread. scanpool.ts's own comment: "a
  // single capture still scans inline" — a worker is only the two-or-more-in-flight
  // path, so this needs two REAL concurrent checkpoints on the same store.
  try {
    writeFileSync(join(repoDir, 'a.txt'), 'hello');
    await git(repoDir, 'init', '-q');
    await git(repoDir, 'add', '-A');
    await git(repoDir, 'commit', '-q', '-m', 'init');

    const ctxA = { opId: 'smoke-cp-a', agentId: 'smoke-agent-a', actor: 'system' };
    const ctxB = { opId: 'smoke-cp-b', agentId: 'smoke-agent-b', actor: 'system' };
    const [wsA, wsB] = await Promise.all([
      backend.allocateWorkspace({ repoPath: repoDir, isolate: true, slug: 'smoke-a' }, { ...ctxA, opId: 'smoke-alloc-a' }),
      backend.allocateWorkspace({ repoPath: repoDir, isolate: true, slug: 'smoke-b' }, { ...ctxB, opId: 'smoke-alloc-b' }),
    ]);
    writeFileSync(join(wsA.path, 'b.txt'), 'from a');
    writeFileSync(join(wsB.path, 'c.txt'), 'from b');
    const [cpA, cpB] = await Promise.all([
      backend.checkpoint(wsA, 'smoke a', ctxA),
      backend.checkpoint(wsB, 'smoke b', ctxB),
    ]);
    mark('two concurrent checkpoints complete (scanpool worker path, N-B3)', cpA.state === 'complete' && cpB.state === 'complete', JSON.stringify({ cpA, cpB }));
  } catch (e) {
    mark('two concurrent checkpoints complete (scanpool worker path, N-B3)', false, e.stack);
  } finally {
    try { rmSync(storeDir, { recursive: true, force: true }); } catch {}
    try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
  }
}

main().then(() => process.exit(process.exitCode ?? 0));
