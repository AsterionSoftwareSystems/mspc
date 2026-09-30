import type { TFunction } from 'i18next';
import i18n, { LANGUAGES } from '@/i18n';
import { agentAccountLabel, labelWithIdentity, profileById } from '@shared/claudeProfiles';
import { accountLabel } from './accountLabel';

/**
 * t-590 S16 (Kelly's review of S14): every surface that shows a Claude account's
 * label goes through here, so a DEFAULT label speaks the UI language everywhere:
 * Settings > Accounts, the agent cards, focus mode's roster and the Add/Edit Agent
 * account pickers. src/shared stays free of i18n; the renderer wraps its lookup.
 */
const defaultWordings = (n: number) => LANGUAGES.map((l) => i18n.getFixedT(l.code)('mainUi.accountN', { n }));

/** A profile's label as shown: a default label in the UI language, a typed one as
 *  written — followed by who is logged in to it when the login recorded that (t-948:
 *  "Trabajo · ana@x.com"). An entry with no id (the pickers' own-login option) is worded
 *  by the caller, and still gets its identity when the caller has one (Ryan, t-948 R1: the
 *  default Codex account, named and logged in, showed only the generic wording). */
export function shownAccountLabel(p: { id?: string | undefined; label: string; identity?: string | undefined }, t: TFunction): string {
  return labelWithIdentity(p.id ? accountLabel({ id: p.id, label: p.label }, t, defaultWordings) : p.label, p.identity);
}

/** An agent's account label as shown; undefined whenever the shared lookup has
 *  nothing to show (unset account, unresolvable id, no config). */
export function shownAgentAccountLabel(
  agent: { account?: string },
  cfg: Parameters<typeof agentAccountLabel>[1],
  t: TFunction
): string | undefined {
  const label = agentAccountLabel(agent, cfg);
  if (label === undefined || !agent.account) return label;
  const identity = cfg ? profileById(cfg, agent.account)?.identity : undefined;
  return shownAccountLabel({ id: agent.account, label, ...(identity ? { identity } : {}) }, t);
}
