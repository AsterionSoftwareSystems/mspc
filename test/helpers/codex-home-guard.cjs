'use strict';
/**
 * t-2112: the pieces of the suite guard in test/0-t2112-codex-home-guard.test.cjs, kept here so
 * the guard's own self-tests can drive them against a fake home.
 *
 * What counts as a leak: a NEW top-level entry under <home>/.codex/{sessions,archived_sessions}/
 * munder-difflin. HiveManager.exposeCodexDataDir creates <scanRoot>/<sha1(hiveRoot)[0:12]>/<agentId>,
 * and every test hive has a fresh random tmp root, so a test that reaches it without a decoy HOME
 * always adds a NEW hive-id dir. The running app's own agents land under the EXISTING hive-id of
 * the real hive, so a new leaf under an existing hive id is deliberately NOT a leak.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const KINDS = ['sessions', 'archived_sessions'];

function scanRoot(home, kind) {
  return path.join(home, '.codex', kind, 'munder-difflin');
}

/** Map of "<kind>/<hiveId>" to the agent ids under it, for every kind. Missing roots are empty. */
function snapshot(home) {
  const out = new Map();
  for (const kind of KINDS) {
    let ids;
    try { ids = fs.readdirSync(scanRoot(home, kind)); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    for (const id of ids) {
      let agents = [];
      try { agents = fs.readdirSync(path.join(scanRoot(home, kind), id)); } catch { /* a file, or gone */ }
      out.set(`${kind}/${id}`, agents);
    }
  }
  return out;
}

/** The entries in `after` that `before` did not have, as "<kind>/<hiveId>/{agents}" strings. */
function grownEntries(before, after) {
  const grown = [];
  for (const [key, agents] of after) {
    if (!before.has(key)) grown.push(`${key}/{${agents.join(',')}}`);
  }
  return grown.sort();
}

/** PIDs of the other test files the node --test runner is running right now (the runner is our
 *  parent), or null when that cannot be known on this platform. */
function runnerSiblings() {
  if (process.platform === 'win32') return null;
  try {
    const out = execFileSync('pgrep', ['-P', String(process.ppid)], { encoding: 'utf8' });
    return out.split('\n').map((s) => Number(s.trim())).filter((p) => p && p !== process.pid);
  } catch (e) {
    if (e.status === 1) return []; // pgrep: nothing matched
    return null;                  // no pgrep, or it failed
  }
}

/** Resolve once `siblings()` has returned an empty list for `stableMs` straight. That is the end
 *  of the suite: the runner keeps a pool of file processes, and the gap between one file exiting
 *  and the next starting is milliseconds, far below `stableMs`. Returns false when siblings()
 *  cannot tell (null). */
async function waitForQuiet({ siblings = runnerSiblings, intervalMs = 500, stableMs = 3000, sleep } = {}) {
  const pause = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let quietSince = null;
  let waited = 0;
  for (;;) {
    const s = siblings();
    if (s === null) return false;
    if (s.length === 0) {
      if (quietSince === null) quietSince = waited;
      if (waited - quietSince >= stableMs) return true;
    } else {
      quietSince = null;
    }
    await pause(intervalMs);
    waited += intervalMs;
  }
}

module.exports = { KINDS, scanRoot, snapshot, grownEntries, runnerSiblings, waitForQuiet };
