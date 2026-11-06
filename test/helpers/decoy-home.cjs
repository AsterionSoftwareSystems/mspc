'use strict';
/**
 * t-2112: point HOME (and USERPROFILE, which os.homedir() reads on Windows) at a fresh temp dir
 * for the duration of a test, so code under test that calls os.homedir() can never touch the
 * operator's real home. Production resolves the global Codex home as join(homedir(), '.codex')
 * and does NOT honour CODEX_HOME, so a decoy HOME is the only isolation that works
 * (research/munder-difflin/t-2112-codex-home-dwight.md).
 *
 * The redirect is checked before returning: if os.homedir() does not report the decoy, it
 * throws before the caller can touch anything. restore() puts both variables back (deleting
 * them if they were unset) and removes the decoy dir.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KEYS = ['HOME', 'USERPROFILE'];

function useDecoyHome(prefix = 'decoy-home-') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) process.env[k] = home;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(home, { recursive: true, force: true });
  };
  if (os.homedir() !== home) {
    restore();
    throw new Error('decoy HOME redirect failed: aborting before touching the real home');
  }
  return { home, restore };
}

/** node:test flavour: the decoy lives until the test ends. */
function decoyHome(t, prefix) {
  const d = useDecoyHome(prefix);
  t.after(d.restore);
  return d.home;
}

module.exports = { useDecoyHome, decoyHome };
