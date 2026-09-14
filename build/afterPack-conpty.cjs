'use strict';
/**
 * electron-builder `afterPack` hook — t-601a.
 *
 * tools/patch-node-pty-conpty.cjs's postinstall entry point is gated on the
 * BUILD HOST's `process.platform`, which is correct for a native install but
 * wrong for packaging: a win32 target cross-packaged from a non-Windows host
 * (kevin, t-601's Linux -> Windows portable build) never sees `win32` there, so
 * the patch silently never applies and the shipped conpty agent stays
 * crash-prone. Runs for EVERY platform electron-builder packages (unlike
 * `afterSign`, mac-only in this config) — gated here on the PACKAGE TARGET
 * (`context.electronPlatformName`), not the host, so it fires exactly when the
 * output actually needs it: a win32 build, on any host. A no-op on darwin/linux
 * targets, and on a win32 target it patches the FILE THAT WILL SHIP —
 * `<appOutDir>/resources/app.asar.unpacked/node_modules/node-pty/lib/
 * conpty_console_list_agent.js` — node-pty is fully asarUnpacked
 * (electron-builder.yml), so this path exists whenever node-pty was packaged;
 * `applyConptyPatch` itself is idempotent and a safe no-op if the file is
 * absent or already patched (e.g. a genuine Windows host build, where the
 * postinstall step already applied it).
 *
 * Kelly's review of d0b503b: `applyConptyPatch` returning false covers BOTH
 * "already patched" (fine) AND "file missing, or its text matches neither the
 * unguarded nor the patched form — e.g. an upstream node-pty change" (NOT
 * fine) — and both skipped silently. That is the exact bug class t-601a
 * fixed: a win32 target quietly shipping a crash-prone conpty agent. So on a
 * win32 target only, verify the POSTCONDITION after calling the patcher — the
 * file must now contain the patch marker, whether this call just wrote it or
 * it was already there — and throw (failing the build loudly) if it doesn't.
 * linux/darwin never reach this check (the early return above).
 */
const fs = require('node:fs');
const path = require('node:path');
const { applyConptyPatch } = require('../tools/patch-node-pty-conpty.cjs');

const PATCH_MARKER = 'PATCHED: AttachConsole can fail';

exports.default = async function afterPackConpty(context) {
  if (context.electronPlatformName !== 'win32') return;
  const agent = path.join(
    context.appOutDir, 'resources', 'app.asar.unpacked',
    'node_modules', 'node-pty', 'lib', 'conpty_console_list_agent.js'
  );
  if (applyConptyPatch(agent)) {
    console.log('[afterPack-conpty] guarded conpty_console_list_agent against AttachConsole crash (win32 target)');
  }
  let content;
  try {
    content = fs.readFileSync(agent, 'utf8');
  } catch (e) {
    throw new Error(`[afterPack-conpty] win32 target but ${agent} is missing or unreadable (${e.message}) — refusing to ship an unverified conpty agent`);
  }
  if (!content.includes(PATCH_MARKER)) {
    throw new Error(`[afterPack-conpty] win32 target but ${agent} does not contain the expected patch marker — an unrecognised node-pty source (upstream changed the unguarded form applyConptyPatch matches?) would otherwise ship silently unpatched`);
  }
};
