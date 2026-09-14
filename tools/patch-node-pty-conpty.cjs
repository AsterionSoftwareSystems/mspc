#!/usr/bin/env node
'use strict';
/**
 * Windows-only node-pty crash guard. No-op when already patched.
 *
 * node-pty forks `conpty_console_list_agent.js` to enumerate console processes
 * when a pty is killed/exits. For a child whose console is already gone — e.g.
 * an agent CLI that manages its own console and exits fast (Antigravity's `agy`)
 * — `getConsoleProcessList(shellPid)` throws "AttachConsole failed" UNCAUGHT in
 * that forked helper, which cascades into a whole-app crash (exit 255). Wrap it
 * so it degrades to an empty list instead.
 *
 * t-601a: `applyConptyPatch` is a pure function of a FILE PATH — it used to be
 * gated on `process.platform`, the BUILD HOST's platform, which is right for a
 * native install (postinstall, after electron-rebuild, re-applied every time)
 * but wrong for packaging: a Windows build cross-packaged from a Linux host has
 * a Linux `process.platform` while the node-pty file it must patch is the
 * win32-targeted one about to ship. That gate silently skipped the patch on
 * every cross-build, shipping a crash-prone conpty agent (kevin, t-601 proof
 * build). The CLI entry point below keeps the exact old host-platform check for
 * the postinstall use; build/afterPack-conpty.cjs calls `applyConptyPatch`
 * directly, gated on electron-builder's PACKAGE TARGET (`context.electronPlatformName`)
 * instead, so it fires for a win32 target regardless of the host running it.
 */
const { readFileSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');

/** Idempotent: true if it patched the file, false if already patched or absent. */
function applyConptyPatch(agentPath) {
  if (!existsSync(agentPath)) return false;
  const src = readFileSync(agentPath, 'utf8');
  // Idempotent: only patch the original unguarded form.
  if (!src.includes('var consoleProcessList = getConsoleProcessList(shellPid);')) return false;

  const guarded =
    'var consoleProcessList = [];\n' +
    '// PATCHED: AttachConsole can fail when the shell console is already gone (e.g.\n' +
    "// a fast-exiting agent CLI that owns its console). Don't let the uncaught throw\n" +
    '// crash this forked helper and cascade into a whole-app crash.\n' +
    'try { consoleProcessList = getConsoleProcessList(shellPid); } catch (e) { consoleProcessList = []; }';

  let out = src.replace('var consoleProcessList = getConsoleProcessList(shellPid);', guarded);
  out = out.replace(
    'process.send({ consoleProcessList: consoleProcessList });',
    'try { process.send({ consoleProcessList: consoleProcessList }); } catch (e) { /* parent gone */ }'
  );
  if (out === src) return false;
  writeFileSync(agentPath, out, 'utf8');
  return true;
}

module.exports = { applyConptyPatch };

// CLI / postinstall entry point — unchanged behavior: gated on the BUILD HOST's
// own platform, re-applied on every install (postinstall, after electron-rebuild).
if (require.main === module) {
  if (process.platform !== 'win32') process.exit(0);
  const agent = join(__dirname, '..', 'node_modules', 'node-pty', 'lib', 'conpty_console_list_agent.js');
  if (applyConptyPatch(agent)) {
    console.log('[patch-node-pty-conpty] guarded conpty_console_list_agent against AttachConsole crash');
  }
}
