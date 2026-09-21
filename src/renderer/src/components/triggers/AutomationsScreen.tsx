import { useState, type CSSProperties, type ReactNode } from 'react';
import type { IconName } from '../Icon';
import { useTranslation } from 'react-i18next';
import { useStore, triggerHistoryVisible } from '@/store/store';
import { PixelButton } from '../PixelButton';
import { AddScheduleForm, MissionEditor, relTime, useMissions, useTargetName } from './SchedulesSection';
import { RuleEditor, useContextRuleCopy, useContextTriggerConfig } from './ContextSection';
import { WebhookEditor, useWebhooks } from './WebhooksSection';
import { OrgSection, useOrgTrigger } from './OrgSection';
import { Callout, Muted, Scroll, Toggle, fmtInterval, weeklyDraft } from './ui';
import { ProPageHeader } from '../ProPageHeader';
import { Icon } from '../Icon';
import { formatWeekly } from '@shared/weeklySchedule';
import { TRIGGER_MODES } from '@shared/triggers';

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
 * Stage 3: each row is the 0.5.2 compact line: a kind icon, the name, ONE descriptor
 * built only from fields the automation has ("Scheduled · every 1h · Pam"), the
 * last-fired stamp where one exists (schedules only: context, webhooks and the
 * organisation record no fire time, so they show none rather than a made-up one),
 * and the same on/off its Office row has.
 * Stage 4: "History" opens the EXISTING trigger history (Command Center's own tab, which
 * exists only once an outside party can reach us, so History shows only then); "New
 * automation" offers ONLY the kinds that can be created, Scheduled (today's add-schedule
 * form) and Webhook (today's add-webhook). The context pair is fixed and the organisation
 * setting is a singleton, so neither is offered.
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

interface Row { key: string; kind: AutomationKind; line: RowLine; editor: () => ReactNode }
/** A row's compact line: every part comes from the automation's own fields. */
interface RowLine { icon: IconName; name: string; descriptor: string[]; stamp?: string; on: boolean; onToggle: () => void }

export function AutomationsScreen() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const [filter, setFilter] = useState<AutomationFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState<'scheduled' | null>(null);
  const showHistory = useStore(triggerHistoryVisible);
  const shows = (kind: AutomationKind) => filter === 'all' || filter === kind;

  const schedules = useMissions();
  const targetName = useTargetName();
  const context = useContextTriggerConfig();
  const ruleCopy = useContextRuleCopy();
  const webhooks = useWebhooks();
  const org = useOrgTrigger();

  // The cadence a schedule already shows on its Office chip: the heartbeat, a weekly
  // calendar, or "every <interval>".
  const cadenceOf = (m: (typeof schedules.missions)[number]) => {
    const weekly = weeklyDraft(m.weekly);
    return m.kind === 'heartbeat' ? t('schedulesSection.beat')
      : weekly ? formatWeekly(weekly, (k, v) => t(k, v))
        : t('triggersTab.descEvery', { interval: fmtInterval(m.intervalMs) });
  };
  const modeLabel = (mode: string) => {
    const m = TRIGGER_MODES.find((x) => x.value === mode);
    return m ? t(m.labelKey) : mode;
  };

  const rows: Row[] = [];
  if (shows('scheduled')) {
    for (const m of schedules.missions) rows.push({
      key: `scheduled:${m.id}`, kind: 'scheduled',
      line: {
        icon: 'clock',
        name: m.id === 'heartbeat' && m.label === 'Floor heartbeat' ? t('schedulesSection.heartbeatLabel')
          : m.id === 'ops-standup' && m.label === 'Hourly ops standup' ? t('schedulesSection.opsStandupLabel') : m.label,
        descriptor: [t('triggersTab.filterScheduled'), cadenceOf(m), targetName(m.to)],
        stamp: m.lastFiredAt ? t('schedulesSection.fired', { time: relTime(Date.now() - m.lastFiredAt, t) }) : t('schedulesSection.notFired'),
        on: m.enabled,
        onToggle: () => schedules.patch(m.id, { enabled: !m.enabled })
      },
      editor: () => <MissionEditor key={m.id} mission={m} agents={agents} onPatch={(f) => schedules.patch(m.id, f)} onDelete={() => schedules.remove(m.id)} showAutoCompact />
    });
  }
  if (shows('context') && context.cfg) {
    const cfg = context.cfg;
    for (const which of ['compact', 'clear'] as const) {
      const copy = ruleCopy(which);
      rows.push({
        key: `context:${which}`, kind: 'context',
        line: {
          icon: 'activity',
          name: copy.title,
          descriptor: [
            t('triggersTab.filterContext'),
            t('triggersTab.descChecksEvery', { interval: fmtInterval(cfg[which].everyMs) }),
            t('triggersTab.descFromPct', { pct: cfg[which].minContextPct, large: cfg[which].minContextPctLargeWindow })
          ],
          on: cfg[which].enabled,
          onToggle: () => context.patch(which, { enabled: !cfg[which].enabled })
        },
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
      line: {
        icon: 'web',
        name: w.name || t('webhooksSection.unnamed'),
        descriptor: [
          t('triggersTab.filterWebhooks'),
          modeLabel(w.mode),
          webhooks.urlFor(w.id) ? t('webhooksSection.reachable') : webhooks.status.running ? t('webhooksSection.noUrlYet') : t('webhooksSection.serverOffline')
        ],
        on: w.enabled,
        onToggle: () => webhooks.patch(w.id, { enabled: !w.enabled })
      },
      editor: () => <WebhookEditor key={w.id} hook={w} url={webhooks.urlFor(w.id)} serverRunning={webhooks.status.running} onPatch={(f, persist) => webhooks.patch(w.id, f, persist)} onDelete={() => webhooks.remove(w.id)} />
    });
  }
  if (shows('organisation')) rows.push({
    key: 'organisation', kind: 'organisation',
    line: {
      icon: 'workers',
      name: t('triggersTab.orgRowName'),
      descriptor: [
        t('triggersTab.filterOrganisation'),
        ...(org.cfg.apiKey.trim() ? [] : [t('orgSection.noKey')]),
        modeLabel(org.cfg.mode)
      ],
      on: org.cfg.enabled,
      onToggle: () => org.apply({ ...org.cfg, enabled: !org.cfg.enabled })
    },
    editor: () => <OrgSection />
  });

  // The selection follows what is on screen: a filter or a delete that hides it falls back to the first row.
  const selected = rows.find((r) => r.key === selectedKey) ?? rows[0] ?? null;

  return (
    <Scroll>
      {/* Title and filter bar; wraps onto a second line in a narrow panel. */}
      {/* t-582: the shared Pro page header (this screen's own since t-551, now one component for every page). */}
      <ProPageHeader data-automations-header title={t('triggersTab.automations')}>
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
        <span style={{ flex: 1 }} />
        {/* The trigger history is Command Center's own tab; it only exists once a webhook or
            an organisation key does (triggerHistoryVisible), so History shows only then. */}
        {showHistory && (
          <PixelButton variant="ghost" size="sm" onClick={() => useStore.getState().requestCommandCenterTab('trigger-history')}>
            {t('commandCenter.tabs.history')}
          </PixelButton>
        )}
        <span style={{ position: 'relative' }}>
          <PixelButton variant="primary" size="sm" onClick={() => setPicking((p) => !p)}>
            {t('triggersTab.newAutomation')}
          </PixelButton>
          {picking && (
            <div role="menu" data-new-automation style={pickMenu}>
              <button type="button" role="menuitem" data-new-kind="scheduled" style={pickItem}
                onClick={() => { setPicking(false); setCreating('scheduled'); }}>
                {t('triggersTab.filterScheduled')}
              </button>
              <button type="button" role="menuitem" data-new-kind="webhooks" style={pickItem}
                onClick={() => { setPicking(false); setCreating(null); const next = webhooks.hooks.length; void webhooks.add().then(() => setSelectedKey(`webhooks:n${next}`)); }}>
                {t('triggersTab.filterWebhooks')}
              </button>
            </div>
          )}
        </span>
      </ProPageHeader>

      {/* Master-detail: the list, and the selected automation's editor beside it.
          Two columns that wrap to one (the editor under the list) in a narrow panel. */}
      <div data-automations-body style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 }}>
        <div data-automations-list style={{ flex: '1 1 300px', minWidth: 0 }}>
          {/* t-551: an empty state only when the list is truly empty ("No endpoints yet." stood over a full list). */}
          {/* t-771 (Ryan M3): the same failed-revoke warning, on the Pro surface too —
              it was reachable from here and rendered nowhere. */}
          {webhooks.revokeNote && <div data-webhook-revoke-note><Callout tone="warn">{webhooks.revokeNote}</Callout></div>}
          {/* t-774: the same two warnings the Office surface draws. Both hooks are shared
              between the skins (t-546), so a note only one of them rendered would be
              missing for half the users — which is precisely how the revoke note above
              went unseen. */}
          {schedules.save.status !== 'ok' && (
            <div data-missions-save-note><Callout tone="warn">
              {schedules.save.status === 'unknown' ? t('schedulesSection.saveUnknown') : t('schedulesSection.saveFailed')}
              {schedules.save.reason ? ' ' + schedules.save.reason : ''}
            </Callout></div>
          )}
          {context.save.status !== 'ok' && (
            <div data-context-save-note><Callout tone="warn">
              {context.save.status === 'unknown' ? t('contextSection.saveUnknown') : t('contextSection.saveFailed')}
              {context.save.reason ? ' ' + context.save.reason : ''}
            </Callout></div>
          )}
          {rows.length === 0 && shows('scheduled') && schedules.missions.length === 0 && <Muted>{t('schedulesSection.nothingScheduled')}</Muted>}
          {rows.length === 0 && shows('context') && !context.cfg && <Muted>{t('contextSection.loading')}</Muted>}
          {rows.length === 0 && shows('webhooks') && webhooks.hooks.length === 0 && <Muted>{t('webhooksSection.noEndpoints')}</Muted>}
          {rows.map((r) => {
            const sel = selected?.key === r.key;
            return (
              <div key={r.key} data-automation-kind={r.kind} data-automation-key={r.key} aria-selected={sel} style={sel ? rowOn : rowOff}>
                <AutomationRow line={r.line} selected={sel} onSelect={() => setSelectedKey(r.key)} />
              </div>
            );
          })}
        </div>
        {/* ONE slot: selecting another row swaps its content, the panel itself stays. */}
        <div data-automation-detail={creating ? 'new:scheduled' : selected?.key ?? ''} style={detailPanel}>
          {creating === 'scheduled'
            ? <AddScheduleForm missions={schedules.missions} persist={schedules.persist} startAdding onDone={() => setCreating(null)} />
            : selected ? selected.editor() : null}
        </div>
      </div>
    </Scroll>
  );
}

/** The 0.5.2 compact row: kind icon, name, descriptor, stamp (only where one exists), on/off.
 *  The name area is the select button; the on/off stays its own control. */
function AutomationRow({ line, selected, onSelect }: { line: RowLine; selected: boolean; onSelect: () => void }) {
  return (
    <div style={rowBox}>
      <button type="button" data-automation-select aria-pressed={selected} onClick={onSelect} style={rowSelect}>
        <span style={rowIcon}><Icon name={line.icon} /></span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span data-automation-name style={rowName}>{line.name}</span>
          <span data-automation-desc style={rowDesc}>{line.descriptor.join(' · ')}</span>
        </span>
      </button>
      {line.stamp && <span data-automation-stamp style={rowStamp}>{line.stamp}</span>}
      <Toggle on={line.on} onClick={line.onToggle} />
    </div>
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
const rowBox: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: '8px 10px',
  background: 'var(--cth-cream-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
};
const rowSelect: CSSProperties = {
  flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
  padding: 0, border: 'none', background: 'transparent', cursor: 'pointer'
};
const rowIcon: CSSProperties = {
  flexShrink: 0, width: 26, height: 26, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  borderRadius: 999, background: 'var(--cth-paper-200)', color: 'var(--cth-ink-700)'
};
const rowName: CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 600, lineHeight: '16px', color: 'var(--cth-ink-900)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
};
const rowDesc: CSSProperties = {
  display: 'block', fontSize: 11, lineHeight: '15px', color: 'var(--cth-ink-500)',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
};
const rowStamp: CSSProperties = { flexShrink: 0, fontSize: 11, color: 'var(--cth-ink-500)', whiteSpace: 'nowrap' };
const pickMenu: CSSProperties = {
  position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 5, minWidth: 160,
  display: 'flex', flexDirection: 'column', padding: 4,
  background: 'var(--cth-cream-100)', boxShadow: '0 0 0 1px var(--cth-ink-300)', borderRadius: 6
};
const pickItem: CSSProperties = {
  padding: '6px 10px', border: 'none', background: 'transparent', textAlign: 'left',
  fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer', borderRadius: 4
};
const detailPanel: CSSProperties = {
  flex: '1 1 300px', minWidth: 0, padding: '8px 10px 10px',
  background: 'var(--cth-cream-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
};
