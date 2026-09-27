import type { TeamFirewallView } from '../../../shared/teamsIpc';

/**
 * t-915 — what the Teams sidebar says about the Windows firewall rule. ONE decision, named once:
 *   - nothing when the rule is in place, when netsh could not be asked (`unknown` — guessing would
 *     send people to fix something that may be fine), off Windows, or on a main that predates this;
 *   - otherwise the reason plus the button that fixes it, which is the epic's definition of done
 *     ("si algo falla, la UI dice exactamente que y ofrece el boton que lo arregla").
 * The button stays on offer after a declined or failed attempt — it is the only way in — but the
 * elevation prompt itself only ever appears because the person pressed it.
 */
export type FirewallNotice = null | { kind: 'missing' | 'running' | 'declined' | 'failed'; port: number };

export function firewallNotice(fw: TeamFirewallView | undefined): FirewallNotice {
  if (!fw) return null;
  if (fw.repair === 'running') return { kind: 'running', port: fw.port };
  if (fw.status !== 'missing') return null;
  return { kind: fw.repair ?? 'missing', port: fw.port };
}
