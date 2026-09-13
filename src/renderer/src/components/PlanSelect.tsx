import { useTranslation } from 'react-i18next';
import { DEFAULT_PROVIDER_PLANS, PROVIDER_PLAN_CATALOG } from '@shared/providerPlans';
import type { AgentProvider } from '@shared/agentProvider';

/** t-583: the plan an account is on (catalog in shared/providerPlans.ts). An unset
 *  account shows its prefilled default; choosing one stores it. Used by the Claude
 *  account rows (ClaudeAccountsSettings) and the other providers' rows
 *  (AccountsSettings). */
export function PlanSelect({ provider, planKey, plans, onChange }: {
  provider: AgentProvider; planKey: string; plans: Record<string, string>; onChange: (key: string, id: string) => void;
}) {
  const { t } = useTranslation();
  const options = PROVIDER_PLAN_CATALOG[provider];
  if (!options) return null;
  const value = plans[planKey] ?? DEFAULT_PROVIDER_PLANS[provider] ?? options[0].id;
  return (
    <label data-plan-select={planKey} title={t('settings.accounts.planTip')} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--cth-ink-700)' }}>
      {t('settings.accounts.plan')}
      <select
        value={value}
        onChange={(e) => onChange(planKey, e.target.value)}
        style={{
          fontFamily: 'var(--cth-font-ui)', fontSize: 12, padding: '2px 4px',
          background: 'var(--cth-paper-100)', border: 'none', color: 'var(--cth-ink-900)',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', borderRadius: 'var(--cth-radius-control)'
        }}
      >
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** t-583: store one account's plan against the latest config on disk (merge, so a
 *  plan chosen elsewhere since this screen opened is kept). */
export async function savePlan(key: string, id: string): Promise<Record<string, string>> {
  const current = await window.cth.getConfig();
  const next = await window.cth.updateConfig({ providerPlans: { ...(current.providerPlans ?? {}), [key]: id } });
  return next.providerPlans ?? {};
}
