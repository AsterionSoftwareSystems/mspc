/**
 * t-531: one agent's out-of-memory kill must never take down the app (Linux).
 *
 * Measured 2026-09-12 (hive/research/munder-difflin/t531-stage0-oom-isolation-kelly.md):
 * the app and every agent's pty tree shared ONE systemd unit with
 * `OOMPolicy=stop`. When the kernel OOM-killed an agent's 2.1 GB build, systemd
 * stopped that whole unit, taking the app and every other agent with it. Agents
 * also ran at the app's own oom_score_adj (200), so a global OOM chose by size
 * alone, and once it chose the app.
 *
 * Two changes, Linux only and best-effort. Any failure leaves the agent exactly
 * where every agent ran before.
 *   1. Right after spawn, the agent's pid is moved into a transient systemd user
 *      scope of its own. This is StartTransientUnit with PIDs=[pid], the same call
 *      `systemd-run --scope` makes for itself. The scope sits in the app's own
 *      slice and is bound to the app's unit, so agents still stop with the app.
 *   2. The agent's oom_score_adj is raised to AGENT_OOM_SCORE_ADJ, so under global
 *      memory pressure the kernel takes an agent process before the app. It is
 *      only ever raised, and the app's own value is never touched.
 *
 * t-531b: the scope runs with `OOMPolicy=continue`. Under systemd's default
 * (`stop`), an OOM kill of anything the agent launched (a build, a test suite)
 * stopped the whole scope and ended the agent's session. Now only the process
 * the kernel chose dies, and the agent sees its command fail and carries on.
 * With `continue` the scope never fails, so its Result cannot say "OOM". The
 * scope cgroup's own `memory.events` does: the kernel bumps `oom_kill` and
 * signals a file change on every OOM kill inside it (OomEventsWatch). Measured
 * live: the watch fires at the kill, the agent keeps running, and the file is
 * gone once the scope ends.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, watch, writeFileSync } from 'node:fs';
// posix, not the platform-dependent variant (t-2154): app.cgroup is a systemd cgroup-unit path,
// always POSIX-style regardless of host OS, and it can contain literal backslashes as systemd's
// own unit-name escaping (`\x2d` for a hyphen) -- on win32 the plain dirname/basename would
// misread those as real separators and split the unit name apart.
import { basename, dirname } from 'node:path/posix';

/** Above the app (200) and Chromium's renderers (300). */
export const AGENT_OOM_SCORE_ADJ = 500;

/** t-531b: after busctl fails to answer (a hung user bus), no attach is tried
 *  for this long, so a hung bus costs one spawn its timeout, not every spawn. */
export const BUS_DOWN_MS = 60_000;

/** An exit by SIGKILL/SIGTERM counts as out of memory only when an OOM kill
 *  landed in the agent's scope this recently. An agent whose build was OOM-killed
 *  an hour ago and is stopped by hand now did not run out of memory. */
export const OOM_EXIT_WINDOW_MS = 2_000;

export type Runner = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const run: Runner = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 3000 });
  return { status: r.status, stdout: typeof r.stdout === 'string' ? r.stdout : '' };
};

const findBusctl = (): string | null =>
  ['/usr/bin/busctl', '/bin/busctl'].find((p) => existsSync(p)) ?? null;

/** The cgroup v2 path of a process, from its /proc/<pid>/cgroup text (the line
 *  `0::<path>`), or null. */
export function cgroupPath(text: string): string | null {
  const line = text.split('\n').find((l) => l.startsWith('0::'));
  return line ? line.slice(3).trim() || null : null;
}

/** The systemd unit a process runs in, from its /proc/<pid>/cgroup (the cgroup v2
 *  line `0::<path>`), or null when that is not a scope or a service. */
export function unitFromCgroup(text: string): string | null {
  const last = (cgroupPath(text) ?? '').split('/').pop() ?? '';
  return /\.(scope|service)$/.test(last) ? last : null;
}

/** A unit name for one agent pty: unit-safe characters only, and unique per spawn,
 *  so a failed unit an earlier run left behind never blocks a respawn of the same id. */
export function agentScopeName(ptyId: string, now = Date.now()): string {
  const safe = ptyId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'agent';
  return `mspc-agent-${safe}-${now.toString(36)}.scope`;
}

/** busctl arguments for StartTransientUnit: move `pid` into `unit`, in the app's
 *  slice, bound to and ordered after the app's unit, surviving an OOM kill of a
 *  child. busctl passes strings verbatim, so the `\x2d` inside the app's unit name
 *  needs no escaping here (systemd-run's -p would). */
export function attachArgs(unit: string, pid: number, appUnit: string, slice: string): string[] {
  return [
    '--user', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager', 'StartTransientUnit', 'ssa(sv)a(sa(sv))',
    unit, 'fail', '5',
    'PIDs', 'au', '1', String(pid),
    'BindsTo', 'as', '1', appUnit,
    'After', 'as', '1', appUnit,
    'OOMPolicy', 's', 'continue',
    'Slice', 's', slice,
    '0'
  ];
}

export interface ProcIo { read(p: string): string; write(p: string, v: string): void }
const procIo: ProcIo = { read: (p) => readFileSync(p, 'utf8'), write: (p, v) => writeFileSync(p, v) };

/** Raise a process's oom_score_adj to `to`. It is never lowered. Linux only, best-effort. */
export function raiseOomScoreAdj(pid: number, to = AGENT_OOM_SCORE_ADJ, platform: NodeJS.Platform = process.platform, io: ProcIo = procIo): boolean {
  if (platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return false;
  const p = `/proc/${pid}/oom_score_adj`;
  try {
    const current = Number(io.read(p).trim());
    if (Number.isFinite(current) && current >= to) return false;
    io.write(p, String(to));
    return true;
  } catch {
    return false;
  }
}

/** The `oom_kill` count in a cgroup's memory.events text, or null. */
export function oomKillCount(text: string): number | null {
  const m = /^oom_kill (\d+)$/m.exec(text);
  return m ? Number(m[1]) : null;
}

export interface EventsIo {
  read(p: string): string;
  watch(p: string, onChange: () => void): { close(): void };
}
const eventsIo: EventsIo = {
  read: (p) => readFileSync(p, 'utf8'),
  watch: (p, onChange) => {
    const w = watch(p, onChange);
    w.on('error', () => { try { w.close(); } catch { /* gone */ } });
    return w;
  }
};

/** Follows one agent scope's memory.events. Every OOM kill inside the scope
 *  raises `oom_kill`; each increase calls `onKill` and stamps `lastKillAt`. The
 *  VALUE is read on every change event, since the first event of a kill can
 *  still show the old count. The watch closes when the file goes away (the
 *  scope ended) and on close(). */
export class OomEventsWatch {
  lastKillAt: number | null = null;
  private count = 0;
  private handle: { close(): void } | null = null;
  /** t-597 (Kelly's nit): once closed, a watch never reports again — even if something
   *  still calls check(), e.g. a restarted claude's session holding the old scope's watch. */
  private closed = false;

  constructor(
    private readonly eventsPath: string,
    private readonly onKill: () => void,
    private readonly io: EventsIo = eventsIo,
    private readonly now: () => number = Date.now
  ) {
    try {
      this.count = oomKillCount(this.io.read(eventsPath)) ?? 0;
      this.handle = this.io.watch(eventsPath, () => this.check());
    } catch { this.handle = null; /* no such cgroup: nothing to follow */ }
  }

  get watching(): boolean { return this.handle !== null; }

  /** Read the count now; called on every change event (and by tests). */
  check(): void {
    if (this.closed) return;
    let text: string;
    try { text = this.io.read(this.eventsPath); } catch { this.close(); return; }
    const next = oomKillCount(text);
    if (next === null || next <= this.count) return;
    this.count = next;
    this.lastKillAt = this.now();
    try { this.onKill(); } catch { /* never throw out of a watch callback */ }
  }

  /** Did an OOM kill land in the scope within `windowMs` of now? */
  killedRecently(windowMs = OOM_EXIT_WINDOW_MS): boolean {
    return this.lastKillAt !== null && this.now() - this.lastKillAt <= windowMs;
  }

  close(): void {
    this.closed = true;
    try { this.handle?.close(); } catch { /* already closed */ }
    this.handle = null;
  }
}

/** t-531c: is this exit an out-of-memory kill? Only an exit by SIGKILL/SIGTERM,
 *  only right after an OOM kill landed in the agent's scope, and NEVER when the
 *  app itself was stopping the agent (PtyManager.kill, killByOwner, t-524's forced
 *  stop). Otherwise a forced stop that happened to land within the window of a
 *  child's OOM kill would be labelled out of memory. */
export function isOomExit(
  signal: number | undefined,
  appStopping: boolean,
  watch: { killedRecently(): boolean } | null | undefined
): boolean {
  if (appStopping || !(signal === 9 || signal === 15) || !watch) return false;
  return watch.killedRecently();
}

export interface AttachedScope { unit: string; eventsPath: string }

export class AgentScopes {
  /** The app's own unit and cgroup; undefined until probed, null when scoping
   *  is not possible here. */
  private app: { unit: string; cgroup: string } | null | undefined;
  private busctl: string | null = null;
  private busDownUntil = 0;

  constructor(
    private readonly runner: Runner = run,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readSelfCgroup: () => string = () => readFileSync('/proc/self/cgroup', 'utf8'),
    private readonly locateBusctl: () => string | null = findBusctl,
    private readonly now: () => number = Date.now
  ) {}

  /** Linux, busctl present, and the app itself running in a systemd unit. Probed once. */
  private probe(): { unit: string; cgroup: string } | null {
    if (this.app !== undefined) return this.app;
    this.app = null;
    if (this.platform !== 'linux') return null;
    this.busctl = this.locateBusctl();
    if (!this.busctl) return null;
    try {
      const text = this.readSelfCgroup();
      const unit = unitFromCgroup(text);
      const cgroup = cgroupPath(text);
      if (unit && cgroup) this.app = { unit, cgroup };
    } catch { /* not under systemd */ }
    return this.app;
  }

  /** Move a freshly spawned agent into a scope of its own, in the app's slice.
   *  Returns the unit and its memory.events path, or null when that is not
   *  possible, and then the agent stays where it is. */
  attach(ptyId: string, pid: number): AttachedScope | null {
    const app = this.probe();
    if (!app || !this.busctl || !Number.isInteger(pid) || pid <= 0) return null;
    if (this.now() < this.busDownUntil) return null;
    const sliceDir = dirname(app.cgroup);
    const unit = agentScopeName(ptyId);
    const r = this.runner(this.busctl, attachArgs(unit, pid, app.unit, basename(sliceDir)));
    // A null status is a timeout or a spawn failure: the bus is not answering.
    if (r.status === null) this.busDownUntil = this.now() + BUS_DOWN_MS;
    if (r.status !== 0) return null;
    return { unit, eventsPath: `/sys/fs/cgroup${sliceDir}/${unit}/memory.events` };
  }
}
