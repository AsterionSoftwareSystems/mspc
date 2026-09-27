import type { TeamFirewallView } from '../../../shared/teamsIpc';

/**
 * t-915 — what the Teams sidebar says about the Windows firewall. ONE decision, named once. Two
 * independent facts, because both can be true at once and each has its own fix:
 *   - `rule`: no rule lets this app in (`missing`), only one of UDP/TCP does (`partial`) — fix: the
 *     elevated repair button — or a rule explicitly blocks it (`blocked`, which beats every allow).
 *     A block is not ours to delete (god, t-915): the sidebar says where it is and how to remove it,
 *     and offers no button, because adding our allow under it would change nothing.
 *   - `publicNetworks`: networks Teams announces on that Windows calls Public, where a
 *     Private+Domain rule does not apply at all. Fix: mark that network private (button, or the
 *     exact Settings path), never a wider rule behind the person's back.
 * Nothing at all when everything is fine, when nothing could be measured (`unknown` — guessing would
 * send people to fix something that may be fine), off Windows, or on a main that predates this.
 * The buttons stay on offer after a declined or failed attempt — they are the only way in — but an
 * elevation prompt only ever appears because the person pressed one.
 */
export interface FirewallNotice {
  rule: 'missing' | 'partial' | 'blocked' | null;
  attempt: 'running' | 'declined' | 'failed' | 'unverified' | null;
  publicNetworks: string[];
  port: number;
}

export function firewallNotice(fw: TeamFirewallView | undefined): FirewallNotice | null {
  if (!fw) return null;
  const rule = fw.status === 'missing' || fw.status === 'partial' || fw.status === 'blocked' ? fw.status : null;
  const publicNetworks = fw.publicNetworks ?? [];
  // `unverified` stays visible even over an `unknown` status: the person pressed a button and is owed
  // the honest answer that the app could not check the result.
  if (!rule && publicNetworks.length === 0 && fw.repair !== 'running' && fw.repair !== 'unverified') return null;
  return { rule, attempt: fw.repair ?? null, publicNetworks, port: fw.port };
}
