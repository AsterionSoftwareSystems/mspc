'use strict';

/**
 * t-2063 (god's exact instruction): before trusting any "headless" launch,
 * verify directly that the process has no open file descriptor connected to
 * a real X11 or Wayland compositor socket — never just trust a CLI flag.
 *
 * Kelly's review (research/munder-difflin/review-t-2063-kelly.md, G1,
 * blocking): the first version matched `readlinkSync(/proc/<pid>/fd/N)`
 * against the X11/Wayland regex directly. For an actual connected SOCKET fd
 * the kernel's readlink is `socket:[<inode>]`, NEVER a path — confirmed
 * directly (a real connection to a real `.X11-unix/X9` socket reads back as
 * `socket:[448478133]`). The old positive tests only planted SYMLINKS
 * pointing at literal path strings, a shape readlink never produces for a
 * real socket, so they passed while the check was a complete no-op against
 * any real compositor connection. `ss -xp` solves this the same way this
 * file now does: it joins the fd's socket inode against `/proc/net/unix`'s
 * last column (the socket's bound/connected path), which that tool reads
 * system-wide — this reads it per-pid (`/proc/<pid>/net/unix`) so it keeps
 * working correctly inside a different network namespace.
 *
 * Abstract sockets (no leading `/`, shown with a leading `@` in
 * /proc/net/unix) are allowed by the regex itself needing no change — it
 * has no `^` anchor, so a leading `@` never blocks the suffix match. But a
 * REAL quirk showed up while testing one: a Node-created abstract socket's
 * name in /proc/net/unix can be followed by a long run of literal trailing
 * `@` padding (confirmed directly: `@test-abstract-123@@@@...@@`, ~70
 * extra `@`s) that would break a `$`-anchored suffix match — stripped
 * before testing, below.
 */

const fs = require('node:fs');
const path = require('node:path');

const COMPOSITOR_SOCKET = /\.X11-unix\/X\d+$|wayland-\d+(\.lock)?$/;

/** The socket inodes (as strings) this pid currently holds open, read from its own fd directory. `readlinkSync` on
 *  a socket fd is always `socket:[<inode>]` — never a path (G1). Throws on a pid that is gone or unreadable; the
 *  caller turns that into `null`, never `false`. */
function openSocketInodes(procDir, pid) {
  const fds = fs.readdirSync(path.join(procDir, String(pid), 'fd'));
  const inodes = new Set();
  for (const fd of fds) {
    let target;
    try {
      target = fs.readlinkSync(path.join(procDir, String(pid), 'fd', fd));
    } catch {
      continue; // fd closed between readdir and readlink — neither a compositor socket nor a lie
    }
    const m = /^socket:\[(\d+)\]$/.exec(target);
    if (m) inodes.add(m[1]);
  }
  return inodes;
}

/** inode -> bound/connected path, from this pid's OWN /proc/<pid>/net/unix (namespace-correct, unlike the global
 *  /proc/net/unix). The path is the 8th whitespace-separated column and is absent for a socket with none (an
 *  anonymous pair) — `undefined` there, never a false match. Trailing `@` padding some abstract sockets show here
 *  (a kernel/libuv quirk, not part of the real name) is stripped so it cannot break a `$`-anchored suffix test. */
function unixSocketPathsOf(procDir, pid) {
  const text = fs.readFileSync(path.join(procDir, String(pid), 'net', 'unix'), 'utf8');
  const map = new Map();
  for (const line of text.split('\n').slice(1)) {
    if (!line.trim()) continue;
    const cols = line.trim().split(/\s+/);
    const inode = cols[6];
    const p = cols.length > 7 ? cols.slice(7).join(' ').replace(/@+$/, '') : undefined;
    if (inode && p) map.set(inode, p);
  }
  return map;
}

/** `null` = pid gone, or `/proc/<pid>/fd` or `/proc/<pid>/net/unix` unreadable (treat as "cannot prove isolation" at
 *  the call site, never as "safe" — G2). `false` = read fine, no compositor socket found. A truthy string = the
 *  real bound/connected path found, for diagnostics. */
function compositorSocketOf(pid, procDir = '/proc') {
  let inodes;
  let paths;
  try {
    inodes = openSocketInodes(procDir, pid);
    paths = unixSocketPathsOf(procDir, pid);
  } catch {
    return null;
  }
  for (const inode of inodes) {
    const p = paths.get(inode);
    if (p && COMPOSITOR_SOCKET.test(p)) return p;
  }
  return false;
}

module.exports = { compositorSocketOf, COMPOSITOR_SOCKET, openSocketInodes, unixSocketPathsOf };
