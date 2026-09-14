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
 */
const path = require('node:path');
const { applyConptyPatch } = require('../tools/patch-node-pty-conpty.cjs');

exports.default = async function afterPackConpty(context) {
  if (context.electronPlatformName !== 'win32') return;
  const agent = path.join(
    context.appOutDir, 'resources', 'app.asar.unpacked',
    'node_modules', 'node-pty', 'lib', 'conpty_console_list_agent.js'
  );
  if (applyConptyPatch(agent)) {
    console.log('[afterPack-conpty] guarded conpty_console_list_agent against AttachConsole crash (win32 target)');
  }
};
