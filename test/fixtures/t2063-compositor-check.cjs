'use strict';

/**
 * t-2063 (god's exact instruction): before trusting any "headless" launch,
 * verify directly that the process has no open file descriptor connected to
 * a real X11 or Wayland compositor socket — never just trust a CLI flag.
 *
 * Kelly's review, round 1 (G1, blocking): `readlinkSync(/proc/<pid>/fd/N)`
 * is always `socket:[<inode>]` for a socket fd, never a path — fixed by
 * resolving the inode through `/proc/<pid>/net/unix`.
 *
 * Kelly's review, round 2 (G1', blocking): `/proc/<pid>/net/unix` only
 * shows a bound PATH for the socket's BOUND/ACCEPTED side (the server/
 * listener) — a CONNECTING client's own entry there is unnamed, shown as
 * `*`. Every real-socket test in round 1 passed only because the test put
 * the server in the SAME process as the check, which is not how a real
 * compositor connection looks: Electron is the CLIENT, Xorg/the Wayland
 * compositor is the server, in a DIFFERENT process entirely. Confirmed
 * directly (Kelly's probe, `ss -xpn` on a server-in-process-A,
 * client-in-child-process-B setup): the client's own line shows `* <peer
 * inode>` for both local and peer fields, with no path anywhere on that
 * line — `/proc/net/unix`-only lookup is still blind here.
 *
 * Fix: `ss -xpn` (not `/proc/net/unix` directly) gives EVERY unix socket's
 * local inode, PEER inode, and bound path together on one line. For the
 * client's own inode, the real path is not on its own line — it is the
 * BOUND PATH on its PEER's line. Resolving one hop through the peer is
 * what makes this work for the real (cross-process) shape; the previous
 * version only ever checked a socket's own line.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const COMPOSITOR_SOCKET = /\.X11-unix\/X\d+$|wayland-\d+(\.lock)?$/;

/** The socket inodes (as strings) this pid currently holds open, read from its own fd directory. `readlinkSync` on
 *  a socket fd is always `socket:[<inode>]` — never a path. Throws on a pid that is gone or unreadable; the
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

/** `ss -xpn` by default; a caller (tests) may inject a different runner that returns the same raw text, or
 *  throws to simulate `ss` missing/failing — which must be indistinguishable from "cannot prove" (null), never
 *  "safe" (G1' mutant: dropping this step, or treating its absence as safe, must turn a planted test red). */
function defaultRunSs() {
  return execFileSync('ss', ['-xpn'], { encoding: 'utf8' });
}

/** Parses `ss -xpn`'s unix-socket lines into inode -> { localAddr, peerInode }. `localAddr` is the bound path, or
 *  the literal `'*'` when this END of the socket has none (an unbound/connecting client — G1'). Lines that do not
 *  match the expected shape (a header line, TCP/UDP lines if ever mixed in) are skipped, not thrown on. */
function parseSsUnix(ssOutput) {
  const byInode = new Map();
  const LINE = /^\S+\s+\S+\s+\d+\s+\d+\s+(\S+)\s+(\d+)\s+(\S+)\s+(\d+)\s+/;
  for (const line of ssOutput.split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    // Same kernel/libuv quirk found in /proc/<pid>/net/unix (G1): an abstract socket's name here can be followed
    // by a long run of literal trailing '@' padding that is not part of the real name — stripped before anything
    // tests this address, so it does not break a `$`-anchored suffix match.
    const [, localAddrRaw, localInode, , peerInode] = m;
    const localAddr = localAddrRaw === '*' ? localAddrRaw : localAddrRaw.replace(/@+$/, '');
    byInode.set(localInode, { localAddr, peerInode });
  }
  return byInode;
}

/** The real bound path behind `inode`, resolving ONE HOP through its peer when this end has none of its own
 *  (G1': the fix). `undefined` when nothing names a path on either end (an anonymous pair, or an unknown inode). */
function resolvedPathOf(byInode, inode) {
  const self = byInode.get(inode);
  if (!self) return undefined;
  if (self.localAddr !== '*') return self.localAddr; // this end IS the bound/server side
  const peer = byInode.get(self.peerInode);
  return peer && peer.localAddr !== '*' ? peer.localAddr : undefined;
}

/** `null` = pid gone, `/proc/<pid>/fd` unreadable, or `ss` is missing/failed (cannot prove isolation — treat
 *  exactly like a real socket at the call site, never as "safe"). `false` = read fine, no compositor socket
 *  found on this pid or its peers. A truthy string = the real bound path found, for diagnostics. */
function compositorSocketOf(pid, procDir = '/proc', runSs = defaultRunSs) {
  let inodes;
  try {
    inodes = openSocketInodes(procDir, pid);
  } catch {
    return null;
  }
  let ssOutput;
  try {
    ssOutput = runSs();
  } catch {
    return null;
  }
  const byInode = parseSsUnix(ssOutput);
  for (const inode of inodes) {
    const resolved = resolvedPathOf(byInode, inode);
    if (resolved && COMPOSITOR_SOCKET.test(resolved)) return resolved;
  }
  return false;
}

module.exports = { compositorSocketOf, COMPOSITOR_SOCKET, openSocketInodes, parseSsUnix, resolvedPathOf, defaultRunSs };
