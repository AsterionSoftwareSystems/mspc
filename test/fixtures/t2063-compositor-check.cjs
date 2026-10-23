'use strict';

/**
 * t-2063 (god's exact instruction): before trusting any "headless" launch,
 * verify directly that the process has no open file descriptor connected to
 * a real X11 or Wayland compositor socket — never just trust a CLI flag.
 * Reads `/proc/<pid>/fd/*` symlinks (the same mechanism `ss -xp`'s own
 * `users:(...)` column is built from, but direct and dependency-free).
 */

const fs = require('node:fs');
const path = require('node:path');

const COMPOSITOR_SOCKET = /\.X11-unix\/X\d+$|wayland-\d+(\.lock)?$/;

/** `null` = pid gone or `/proc/<pid>/fd` unreadable (treat as "cannot prove
 *  isolation" at the call site, never as "safe"). `false` = no compositor fd
 *  found. A truthy string = the actual socket path found, for diagnostics. */
function compositorSocketOf(pid, procDir = '/proc') {
  let fds;
  try {
    fds = fs.readdirSync(path.join(procDir, String(pid), 'fd'));
  } catch {
    return null;
  }
  for (const fd of fds) {
    let target;
    try {
      target = fs.readlinkSync(path.join(procDir, String(pid), 'fd', fd));
    } catch {
      continue; // fd closed between readdir and readlink — not a compositor socket either way
    }
    if (COMPOSITOR_SOCKET.test(target)) return target;
  }
  return false;
}

module.exports = { compositorSocketOf, COMPOSITOR_SOCKET };
