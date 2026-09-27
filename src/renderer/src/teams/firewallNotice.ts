import type { TeamFirewallView } from '../../../shared/teamsIpc';

/**
 * t-915 — what the Teams sidebar says about the Windows firewall. ONE decision, named once. Two
 * independent facts, because both can be true at once and each has its own fix:
 *   - `rule`: no rule lets this app in (`missing`), or one explicitly blocks it (`blocked`, which
 *     beats every allow). Fix: the elevated repair button.
 *   - `publicNetworks`: networks Teams announces on that Windows calls Public, where a
 *     Private+Domain rule does not apply at all. Fix: mark that network private (button, or the
 *     exact Settings path), never a wider rule behind the person's back.
 * Nothing at all when everything is fine, when nothing could be measured (`unknown` — guessing would
 * send people to fix something that may be fine), off Windows, or on a main that predates this.
 * The buttons stay on offer after a declined or failed attempt — they are the only way in — but an
 * elevation prompt only ever appears because the person pressed one.
 */
export interface FirewallNotice {
  rule: 'missing' | 'blocked' | null;
  attempt: 'running' | 'declined' | 'failed' | null;
  publicNetworks: string[];
  port: number;
}

export function firewallNotice(fw: TeamFirewallView | undefined): FirewallNotice | null {
  if (!fw) return null;
  const rule = fw.status === 'missing' || fw.status === 'blocked' ? fw.status : null;
  const publicNetworks = fw.publicNetworks ?? [];
  if (!rule && publicNetworks.length === 0 && fw.repair !== 'running') return null;
  return { rule, attempt: fw.repair ?? null, publicNetworks, port: fw.port };
}
