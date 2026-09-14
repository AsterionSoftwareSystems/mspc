/**
 * t-524 stage 1: stop an agent's WHOLE process tree, and PROVE it is gone.
 *
 * procKill.ts's sweep kills the pty leader's PROCESS GROUP. It assumes forkpty's
 * setsid makes that group cover every descendant, but it does not cover a
 * descendant that left the group: an MCP server spawned `detached`, a tool run
 * through setsid or nohup, anything that called setpgid. Those survived a stop
 * (t-524 stage 0). This module walks the real parent → child tree instead:
 *
 *   1. SNAPSHOT the tree BEFORE any signal: every descendant by ppid, each with
 *      its START TIME, so a pid the kernel recycles later is never touched;
 *   2. SIGTERM every member, and wait up to graceMs for them to go;
 *   3. SIGKILL whatever is still alive AND still the same process;
 *   4. VERIFY, and return the survivors (none = the tree is gone).
 *
 * It never signals a process outside the snapshot. Linux reads /proc; macOS
 * reads `ps`; Windows falls back to taskkill /T /F on the leader.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { hardKillTree, isAlive } from './procKill';

export interface ProcEntry { pid: number; ppid: number; start: string; state: string }

/** One /proc/<pid>/stat line. The command name may hold spaces and parens, so
 *  the fields are read after the LAST ')': state (3), ppid (4), starttime (22). */
export function parseStat(pid: number, text: string): ProcEntry | null {
  const close = text.lastIndexOf(')');
  if (close < 0) return null;
  const f = text.slice(close + 2).split(' ');
  const ppid = Number(f[1]);
  const start = f[19];
  if (!Number.isInteger(ppid) || !start) return null;
  return { pid, ppid, start, state: f[0] ?? '' };
}

/** t-562r: `ps` runs on the main thread, so it is bounded like the other sync helpers. */
const PS_TIMEOUT_MS = 3000;

export interface ListProcessesDeps {
  platform?: NodeJS.Platform;
  exec?: (cmd: string, args: string[], opts: { encoding: 'utf8'; timeout: number }) => string;
}

/** Every process on the machine: pid, ppid, start time, state. */
export function listProcesses(deps: ListProcessesDeps = {}): ProcEntry[] {
  const platform = deps.platform ?? process.platform;
  if (platform === 'linux') {
    const out: ProcEntry[] = [];
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const e = parseStat(Number(name), readFileSync(`/proc/${name}/stat`, 'utf8'));
        if (e) out.push(e);
      } catch { /* it exited while we looked */ }
    }
    return out;
  }
  if (platform === 'win32') return [];
  try {
    // A ps that hangs past the timeout throws (ETIMEDOUT) and lands in the catch: an empty table, as before.
    const exec = deps.exec ?? ((cmd, args, opts) => execFileSync(cmd, args, opts));
    const text = exec('ps', ['-A', '-o', 'pid=,ppid=,stat=,lstart='], { encoding: 'utf8', timeout: PS_TIMEOUT_MS });
    const out: ProcEntry[] = [];
    for (const line of text.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
      if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), state: m[3], start: m[4] });
    }
    return out;
  } catch { return []; }
}

/** A zombie or dead entry holds no resources and cannot be killed again. */
const isLive = (e: ProcEntry): boolean => !/^[ZX]/.test(e.state);

/** rootPid and every descendant, by ppid, breadth first. Empty when root is gone. */
export function descendantTree(rootPid: number, table: ProcEntry[]): ProcEntry[] {
  const root = table.find((e) => e.pid === rootPid);
  if (!root) return [];
  const byParent = new Map<number, ProcEntry[]>();
  for (const e of table) {
    const kids = byParent.get(e.ppid);
    if (kids) kids.push(e); else byParent.set(e.ppid, [e]);
  }
  const out: ProcEntry[] = [root];
  const seen = new Set<number>([rootPid]);
  for (let i = 0; i < out.length; i++) {
    for (const child of byParent.get(out[i].pid) ?? []) {
      if (!seen.has(child.pid)) { seen.add(child.pid); out.push(child); }
    }
  }
  return out;
}

export interface TreeKillDeps {
  list?: () => ProcEntry[];
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}
export interface TreeKillResult { targeted: number; forced: number; survivors: ProcEntry[] }

export async function killTreeVerified(rootPid: number, graceMs = 3000, deps: TreeKillDeps = {}): Promise<TreeKillResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (process.platform === 'win32' && !deps.list) {
    hardKillTree(rootPid);
    await sleep(500);
    return { targeted: 1, forced: 1, survivors: isAlive(rootPid) ? [{ pid: rootPid, ppid: 0, start: '', state: '' }] : [] };
  }
  const list = deps.list ?? listProcesses;
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => { process.kill(pid, signal); });
  const now = deps.now ?? Date.now;
  const tree = descendantTree(rootPid, list()).filter(isLive);
  const key = (e: ProcEntry): string => `${e.pid}:${e.start}`;
  /** The snapshot members that are still alive AND still the same process. */
  const alive = (): ProcEntry[] => {
    const current = new Set(list().filter(isLive).map(key));
    return tree.filter((e) => current.has(key(e)));
  };
  const signal = (members: ProcEntry[], sig: NodeJS.Signals): void => {
    for (const e of members) { try { kill(e.pid, sig); } catch { /* already gone */ } }
  };
  const known = new Set(tree.map(key));
  /** Kelly's blocker (d342399): a member can start a NEW child after the snapshot
   *  (a SIGTERM trap, a supervisor). Re-walk the descendants of every member still
   *  alive and adopt the newcomers (pid + start time), so they are signalled and
   *  verified too. */
  const adopt = (sig: NodeJS.Signals | null): void => {
    const table = list();
    for (const m of alive()) {
      for (const d of descendantTree(m.pid, table)) {
        if (!isLive(d) || known.has(key(d))) continue;
        known.add(key(d));
        tree.push(d);
        if (sig) signal([d], sig);
      }
    }
  };
  signal(tree, 'SIGTERM');
  const deadline = now() + graceMs;
  adopt('SIGTERM');
  let left = alive();
  while (left.length && now() < deadline) { await sleep(100); adopt('SIGTERM'); left = alive(); }
  adopt(null); // once more right before SIGKILL
  left = alive();
  let forced = 0;
  if (left.length) {
    forced = left.length;
    signal(left, 'SIGKILL');
    for (let i = 0; i < 40 && left.length; i++) { await sleep(50); left = alive(); }
  }
  return { targeted: tree.length, forced, survivors: left };
}

/** t-524 stage 2 (b), after Kelly's review of 9773fe6: with a scope, the scope's
 *  leftovers alone miss a tree member OUTSIDE it that resisted SIGKILL (a child forked
 *  before the t-531 attach stays in the app's scope). Survivors = the scope's leftovers
 *  UNION the tree's survivors that are still the same live process (pid + start time;
 *  one the scope kill took is not reported), by pid. No scope: the tree's, as they are. */
export function mergeSurvivors(
  tree: ProcEntry[],
  scopeLeft: number[] | null,
  list: () => ProcEntry[] = listProcesses
): Array<{ pid: number }> {
  if (!scopeLeft) return tree.map((e) => ({ pid: e.pid }));
  const current = tree.length ? new Set(list().filter(isLive).map((e) => `${e.pid}:${e.start}`)) : new Set<string>();
  const pids = new Set(scopeLeft);
  for (const e of tree) if (current.has(`${e.pid}:${e.start}`)) pids.add(e.pid);
  return [...pids].map((pid) => ({ pid }));
}

/** t-524 (god's decision after Kelly's review): on Linux an agent pty lives in its
 *  OWN systemd scope (t-531, mspc-agent-*.scope), whose cgroup holds every process
 *  the agent started, setsid escapes and re-parented orphans included. Returns that
 *  scope's cgroup directory, read from the leader's /proc/<pid>/cgroup BEFORE any
 *  signal, and ONLY if it is exactly this agent's own scope. null = no scope (macOS,
 *  Windows, a tty/ssh launch): the tree walk is then the whole answer. */
export function scopeCgroupDir(
  pid: number,
  expectedUnit: string | null | undefined,
  read: (p: string) => string = (p) => readFileSync(p, 'utf8'),
  exists: (p: string) => boolean = existsSync
): string | null {
  if (!expectedUnit || !/^mspc-agent-[A-Za-z0-9_.-]+\.scope$/.test(expectedUnit)) return null;
  let text: string;
  try { text = read(`/proc/${pid}/cgroup`); } catch { return null; }
  const line = text.split('\n').find((l) => l.startsWith('0::'));
  if (!line) return null;
  const rel = line.slice(3).trim();
  if (rel.split('/').pop() !== expectedUnit) return null; // never another scope
  const dir = join('/sys/fs/cgroup', rel);
  return exists(join(dir, 'cgroup.kill')) ? dir : null;
}

/** Kill EVERY process in that scope at once (cgroup.kill, kernel >= 5.14) and verify
 *  cgroup.procs is empty; the pids still listed are the survivors. A scope whose
 *  directory is gone has nothing left in it. */
export async function killScopeVerified(
  dir: string,
  deps: { read?: (p: string) => string; write?: (p: string, v: string) => void; sleep?: (ms: number) => Promise<void> } = {}
): Promise<{ survivors: number[] }> {
  const read = deps.read ?? ((p: string) => readFileSync(p, 'utf8'));
  const write = deps.write ?? ((p: string, v: string) => writeFileSync(p, v));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const procs = (): number[] => {
    try { return read(join(dir, 'cgroup.procs')).split('\n').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0); } catch { return []; }
  };
  if (!procs().length) return { survivors: [] };
  try { write(join(dir, 'cgroup.kill'), '1'); } catch { /* the survivors below say so */ }
  let left = procs();
  for (let i = 0; i < 40 && left.length; i++) { await sleep(50); left = procs(); }
  return { survivors: left };
}
