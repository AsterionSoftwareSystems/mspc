import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { AddScheduleForm, MissionRow, useMissions, useTargetName } from './SchedulesSection';
import { ContextRuleCard, useContextTriggerConfig } from './ContextSection';
import { AddWebhookButton, WebhookRow, useWebhooks } from './WebhooksSection';
import { OrgSection, useOrgTrigger } from './OrgSection';
import { Muted, Scroll, SubCard, SubHeader, Toggle } from './ui';

/**
 * AUTOMATIONS — the Pro screen for everything that can start work without a
 * human typing (t-546, Jim's plan hive/research/munder-difflin/t546-automations-jim.md,
 * reference: Nicolás's capture of 0.5.2's Automations, 2026-09-12).
 *
 * Stage 1: one list of every kind, filterable. The rows ARE the existing ones
 * (a schedule, the fixed context pair, each webhook, the organisation setting),
 * each with the toggle it always had and its editor opening inline, driven by
 * the SAME data hooks the Office sections use. Office never renders this: it
 * keeps the four stacked sections exactly as before (TriggersTab picks by skin),
 * so each kind has one owner at a time. Adding a schedule or a webhook stays
 * under the list until "New automation" takes over (stage 4).
 */
export type AutomationKind = 'scheduled' | 'context' | 'webhooks' | 'organisation';
export type AutomationFilter = 'all' | AutomationKind;

export const AUTOMATION_FILTERS: ReadonlyArray<{ key: AutomationFilter; labelKey: string }> = [
  { key: 'all', labelKey: 'triggersTab.filterAll' },
  { key: 'scheduled', labelKey: 'triggersTab.filterScheduled' },
  { key: 'context', labelKey: 'triggersTab.filterContext' },
  { key: 'webhooks', labelKey: 'triggersTab.filterWebhooks' },
  { key: 'organisation', labelKey: 'triggersTab.filterOrganisation' }
];

export function AutomationsScreen() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const [filter, setFilter] = useState<AutomationFilter>('all');
  const shows = (kind: AutomationKind) => filter === 'all' || filter === kind;

  const schedules = useMissions();
  const targetName = useTargetName();
  const context = useContextTriggerConfig();
  const webhooks = useWebhooks();

  return (
    <Scroll>
      {/* Title and filter bar; wraps onto a second line in a narrow panel. */}
      <div data-automations-header style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
        <span style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 15, fontWeight: 600, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
          {t('triggersTab.automations')}
        </span>
        <div role="tablist" aria-label={t('triggersTab.automations')} style={filterBar}>
          {AUTOMATION_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              data-automation-filter={f.key}
              onClick={() => setFilter(f.key)}
              style={filter === f.key ? filterOn : filterOff}
            >
              {t(f.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div data-automations-list>
        {shows('scheduled') && (
          <>
            {schedules.missions.length === 0 && <Muted>{t('schedulesSection.nothingScheduled')}</Muted>}
            {schedules.missions.map((m) => (
              <div key={m.id} data-automation-kind="scheduled">
                <MissionRow
                  mission={m}
                  targetName={targetName}
                  agents={agents}
                  onPatch={(fields) => schedules.patch(m.id, fields)}
                  onDelete={() => schedules.remove(m.id)}
                />
              </div>
            ))}
          </>
        )}

        {shows('context') && (context.cfg
          ? (['compact', 'clear'] as const).map((which) => (
            <div key={which} data-automation-kind="context">
              <ContextRuleCard which={which} rule={context.cfg![which]} onPatch={(fields) => context.patch(which, fields)} />
            </div>
          ))
          : <Muted>{t('contextSection.loading')}</Muted>)}

        {shows('webhooks') && (
          <>
            {webhooks.hooks.length === 0 && <Muted>{t('webhooksSection.noEndpoints')}</Muted>}
            {webhooks.hooks.map((w) => (
              <div key={w.id} data-automation-kind="webhooks">
                <WebhookRow
                  hook={w}
                  url={webhooks.urlFor(w.id)}
                  serverRunning={webhooks.status.running}
                  onPatch={(fields, persist) => webhooks.patch(w.id, fields, persist)}
                  onDelete={() => webhooks.remove(w.id)}
                />
              </div>
            ))}
          </>
        )}

        {shows('organisation') && (
          <div data-automation-kind="organisation">
            <OrgRow />
          </div>
        )}
      </div>

      {/* Creating stays exactly where each kind had it, until "New automation" (stage 4). */}
      {shows('scheduled') && <AddScheduleForm missions={schedules.missions} persist={schedules.persist} />}
      {shows('webhooks') && <AddWebhookButton minting={webhooks.minting} onAdd={() => { void webhooks.add(); }} />}
    </Scroll>
  );
}

/** The organisation setting as a row: its on/off where the other rows keep theirs,
 *  and the whole existing form (key, trust) inside. A singleton: never added or deleted. */
function OrgRow() {
  const { t } = useTranslation();
  const { cfg, apply } = useOrgTrigger();
  const [open, setOpen] = useState(false);
  return (
    <SubCard>
      <SubHeader
        open={open}
        onToggle={() => setOpen((o) => !o)}
        title={t('triggersTab.filterOrganisation')}
        sub={t('triggersTab.organisationBlurb')}
        right={<Toggle on={cfg.enabled} onClick={() => apply({ ...cfg, enabled: !cfg.enabled })} />}
      />
      {open && (
        <div style={{ marginTop: 4 }}>
          <OrgSection />
        </div>
      )}
    </SubCard>
  );
}

// The Pro segmented control, as the Memory screen's Graph | List | Results (t-520).
const filterBar: CSSProperties = {
  display: 'inline-flex', flexWrap: 'wrap', gap: 2, padding: 2, borderRadius: 8,
  background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
};
const filterOff: CSSProperties = {
  padding: '3px 12px', border: 'none', borderRadius: 6, background: 'transparent',
  color: 'var(--cth-ink-500)', fontSize: 12, cursor: 'pointer'
};
const filterOn: CSSProperties = {
  ...filterOff, background: 'var(--cth-cream-100)', color: 'var(--cth-ink-900)', fontWeight: 600,
  boxShadow: '0 0 0 1px var(--cth-ink-300)'
};
