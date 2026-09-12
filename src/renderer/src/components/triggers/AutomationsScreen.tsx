import { useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { AddScheduleForm, MissionEditor, MissionRowHeader, useMissions, useTargetName } from './SchedulesSection';
import { RuleEditor, useContextRuleCopy, useContextTriggerConfig } from './ContextSection';
import { AddWebhookButton, WebhookEditor, WebhookRowHeader, useWebhooks } from './WebhooksSection';
import { OrgSection, useOrgTrigger } from './OrgSection';
import { Callout, Muted, Scroll, SubCard, SubHeader, Toggle } from './ui';

/**
 * AUTOMATIONS — the Pro screen for everything that can start work without a
 * human typing (t-546, Jim's plan hive/research/munder-difflin/t546-automations-jim.md,
 * reference: Nicolás's capture of 0.5.2's Automations, 2026-09-12).
 *
 * Stage 1: one list of every kind, filterable, from the SAME data hooks the Office
 * sections use (TriggersTab mounts one or the other by skin: one owner per kind).
 * Stage 2: master-detail. The list shows each automation's EXISTING header line
 * (name, what it does, its on/off); selecting one puts that kind's EXISTING editor,
 * moved out of its row as it was, in the panel beside it (under it when narrow).
 * The schedule editor here also exposes the mission's existing `autoCompact` field.
 * Adding a schedule or a webhook stays under the list until "New automation" (stage 4).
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

interface Row { key: string; kind: AutomationKind; header: (selected: boolean, select: () => void) => ReactNode; editor: () => ReactNode }

export function AutomationsScreen() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const [filter, setFilter] = useState<AutomationFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const shows = (kind: AutomationKind) => filter === 'all' || filter === kind;

  const schedules = useMissions();
  const targetName = useTargetName();
  const context = useContextTriggerConfig();
  const ruleCopy = useContextRuleCopy();
  const webhooks = useWebhooks();
  const org = useOrgTrigger();

  const rows: Row[] = [];
  if (shows('scheduled')) {
    for (const m of schedules.missions) rows.push({
      key: `scheduled:${m.id}`, kind: 'scheduled',
      header: (sel, select) => <MissionRowHeader mission={m} targetName={targetName} open={sel} onToggleOpen={select} onPatch={(f) => schedules.patch(m.id, f)} />,
      editor: () => <MissionEditor key={m.id} mission={m} agents={agents} onPatch={(f) => schedules.patch(m.id, f)} onDelete={() => schedules.remove(m.id)} showAutoCompact />
    });
  }
  if (shows('context') && context.cfg) {
    const cfg = context.cfg;
    for (const which of ['compact', 'clear'] as const) {
      const copy = ruleCopy(which);
      rows.push({
        key: `context:${which}`, kind: 'context',
        header: (sel, select) => (
          <SubHeader open={sel} onToggle={select} title={copy.title} sub={copy.blurb}
            right={<Toggle on={cfg[which].enabled} onClick={() => context.patch(which, { enabled: !cfg[which].enabled })} />} />
        ),
        editor: () => (
          <>
            {copy.caution && <Callout tone={cfg[which].enabled ? 'warn' : 'note'}>{copy.caution}</Callout>}
            <RuleEditor rule={cfg[which]} messageLabel={copy.messageLabel} messageHint={copy.messageHint} messagePlaceholder={copy.messagePlaceholder} onPatch={(f) => context.patch(which, f)} />
          </>
        )
      });
    }
  }
  if (shows('webhooks')) {
    for (const w of webhooks.hooks) rows.push({
      key: `webhooks:${w.id}`, kind: 'webhooks',
      header: (sel, select) => <WebhookRowHeader hook={w} url={webhooks.urlFor(w.id)} serverRunning={webhooks.status.running} open={sel} onToggleOpen={select} onPatch={(f, persist) => webhooks.patch(w.id, f, persist)} />,
      editor: () => <WebhookEditor key={w.id} hook={w} url={webhooks.urlFor(w.id)} serverRunning={webhooks.status.running} onPatch={(f, persist) => webhooks.patch(w.id, f, persist)} onDelete={() => webhooks.remove(w.id)} />
    });
  }
  if (shows('organisation')) rows.push({
    key: 'organisation', kind: 'organisation',
    header: (sel, select) => (
      <SubHeader open={sel} onToggle={select} title={t('triggersTab.filterOrganisation')} sub={t('triggersTab.organisationBlurb')}
        right={<Toggle on={org.cfg.enabled} onClick={() => org.apply({ ...org.cfg, enabled: !org.cfg.enabled })} />} />
    ),
    editor: () => <OrgSection />
  });

  // The selection follows what is on screen: a filter or a delete that hides it falls back to the first row.
  const selected = rows.find((r) => r.key === selectedKey) ?? rows[0] ?? null;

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

      {/* Master-detail: the list, and the selected automation's editor beside it.
          Two columns that wrap to one (the editor under the list) in a narrow panel. */}
      <div data-automations-body style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 }}>
        <div data-automations-list style={{ flex: '1 1 300px', minWidth: 0 }}>
          {shows('scheduled') && schedules.missions.length === 0 && <Muted>{t('schedulesSection.nothingScheduled')}</Muted>}
          {shows('context') && !context.cfg && <Muted>{t('contextSection.loading')}</Muted>}
          {shows('webhooks') && webhooks.hooks.length === 0 && <Muted>{t('webhooksSection.noEndpoints')}</Muted>}
          {rows.map((r) => {
            const sel = selected?.key === r.key;
            return (
              <div key={r.key} data-automation-kind={r.kind} data-automation-key={r.key} aria-selected={sel} style={sel ? rowOn : rowOff}>
                <SubCard>{r.header(sel, () => setSelectedKey(r.key))}</SubCard>
              </div>
            );
          })}
          {/* Creating stays exactly where each kind had it, until "New automation" (stage 4). */}
          {shows('scheduled') && <AddScheduleForm missions={schedules.missions} persist={schedules.persist} />}
          {shows('webhooks') && <AddWebhookButton minting={webhooks.minting} onAdd={() => { void webhooks.add(); }} />}
        </div>
        {/* ONE slot: selecting another row swaps its content, the panel itself stays. */}
        <div data-automation-detail={selected?.key ?? ''} style={detailPanel}>
          {selected ? selected.editor() : null}
        </div>
      </div>
    </Scroll>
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
// The selected row carries t-517c's cue: a ring, not a fill alone.
const rowOff: CSSProperties = { borderRadius: 2 };
const rowOn: CSSProperties = { borderRadius: 2, boxShadow: '0 0 0 2px var(--cth-ink-700)' };
const detailPanel: CSSProperties = {
  flex: '1 1 300px', minWidth: 0, padding: '8px 10px 10px',
  background: 'var(--cth-cream-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
};
