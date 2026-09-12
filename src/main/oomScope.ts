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
 *      `systemd-run --scope` makes for itself. The scope is bound to the app's
 *      unit, so agents still stop with the app. An OOM kill then fails only that
 *      scope.
 *   2. The agent's oom_score_adj is raised to AGENT_OOM_SCORE_ADJ, so under global
 *      memory pressure the kernel takes an agent process before the app. It is
 *      only ever raised, and the app's own value is never touched.
 * When an agent exits by a signal, its scope's Result says whether the OOM killer
 * did it.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Above the app (200) and Chromium's renderers (300). */
export const AGENT_OOM_SCORE_ADJ = 500;

export type Runner = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const run: Runner = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 3000 });
  return { status: r.status, stdout: typeof r.stdout === 'string' ? r.stdout : '' };
};

const findBusctl = (): string | null =>
  ['/usr/bin/busctl', '/bin/busctl'].find((p) => existsSync(p)) ?? null;

/** The systemd unit a process runs in, from its /proc/<pid>/cgroup (the cgroup v2
 *  line `0::<path>`), or null when that is not a scope or a service. */
export function unitFromCgroup(text: string): string | null {
  const line = text.split('\n').find((l) => l.startsWith('0::'));
  const last = line ? line.slice(3).trim().split('/').pop() ?? '' : '';
  return /\.(scope|service)$/.test(last) ? last : null;
}

/** A unit name for one agent pty: unit-safe characters only, and unique per spawn,
 *  so a failed unit an earlier run left behind never blocks a respawn of the same id. */
export function agentScopeName(ptyId: string, now = Date.now()): string {
  const safe = ptyId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'agent';
  return `mspc-agent-${safe}-${now.toString(36)}.scope`;
}

/** busctl arguments for StartTransientUnit: move `pid` into `unit`, bound to and
 *  ordered after the app's unit. busctl passes strings verbatim, so the `\x2d`
 *  inside the app's unit name needs no escaping here (systemd-run's -p would). */
export function attachArgs(unit: string, pid: number, appUnit: string): string[] {
  return [
    '--user', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager', 'StartTransientUnit', 'ssa(sv)a(sa(sv))',
    unit, 'fail', '3',
    'PIDs', 'au', '1', String(pid),
    'BindsTo', 'as', '1', appUnit,
    'After', 'as', '1', appUnit,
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

export class AgentScopes {
  /** The app's own unit; undefined until probed, null when scoping is not possible here. */
  private appUnit: string | null | undefined;
  private busctl: string | null = null;

  constructor(
    private readonly runner: Runner = run,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readSelfCgroup: () => string = () => readFileSync('/proc/self/cgroup', 'utf8'),
    private readonly locateBusctl: () => string | null = findBusctl
  ) {}

  /** Linux, busctl present, and the app itself running in a systemd unit. Probed once. */
  private app(): string | null {
    if (this.appUnit !== undefined) return this.appUnit;
    this.appUnit = null;
    if (this.platform !== 'linux') return null;
    this.busctl = this.locateBusctl();
    if (!this.busctl) return null;
    try { this.appUnit = unitFromCgroup(this.readSelfCgroup()); } catch { /* not under systemd */ }
    return this.appUnit;
  }

  /** Move a freshly spawned agent into a scope of its own. Returns the unit name,
   *  or null when that is not possible, and then the agent stays where it is. */
  attach(ptyId: string, pid: number): string | null {
    const appUnit = this.app();
    if (!appUnit || !this.busctl || !Number.isInteger(pid) || pid <= 0) return null;
    const unit = agentScopeName(ptyId);
    return this.runner(this.busctl, attachArgs(unit, pid, appUnit)).status === 0 ? unit : null;
  }

  /** Was this agent's scope stopped by the kernel's OOM killer? A unit that did not
   *  end in success is cleared once it has been read, so none lingers. */
  wasOomKilled(unit: string): boolean {
    const r = this.runner('systemctl', ['--user', 'show', unit, '-p', 'Result', '--value']);
    const result = r.status === 0 ? r.stdout.trim() : '';
    if (result && result !== 'success') this.runner('systemctl', ['--user', 'reset-failed', unit]);
    return result === 'oom-kill';
  }
}
