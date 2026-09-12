import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SchedulesSection } from './SchedulesSection';
import { ContextSection } from './ContextSection';
import { WebhooksSection } from './WebhooksSection';
import { OrgSection } from './OrgSection';
import { Chip, Muted, Scroll, TriggerCard } from './ui';
import { useAppSkin } from '@/design/skin';

/**
 * TRIGGERS — every way the floor gets woken up without a human typing, in one
 * tab. Four types (src/shared/triggers.ts is the contract): schedules, context,
 * webhooks and organisation. Schedules is the oldest and used to BE this tab.
 *
 * This panel is a sidebar, so four flat forms would open as a wall. Each type is
 * a collapsed card carrying its name, a one-line "what this is", and a live
 * summary chip; schedules opens expanded because it is the incumbent and the
 * office calendar deep-links here. Inside a card, each row collapses the same
 * way, so nothing is more than two disclosures from legible.
 */
export function TriggersTab() {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [schedulesSummary, setSchedulesSummary] = useState('');
  const [contextSummary, setContextSummary] = useState('');
  const [webhooksSummary, setWebhooksSummary] = useState('');
  const [orgSummary, setOrgSummary] = useState('');
  // t-533 (B3, t512-backlog-jim.md item 6): Pro-only, one status line per
  // channel, above the list (sec-04). Slack's own on/off state is config,
  // read the same way FloorTab already reads costCapTokens etc.
  const [slackEnabled, setSlackEnabled] = useState(false);
  useEffect(() => {
    window.cth.getConfig().then((c) => setSlackEnabled(c.slackEnabled ?? false)).catch(() => { /* noop */ });
  }, []);

  return (
    <Scroll>
      {skin === 'professional' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
          {/* Webhooks' own summary — the SAME "{{count}} · {{state}}" text its
              own TriggerCard chip already shows (WebhooksSection.tsx), not a
              second, independently-derived line. TriggerCard mounts its
              children regardless of collapsed state, so this is populated
              whether or not the Webhooks card has ever been opened. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-900)' }}>
              {t('triggersTab.channelWebhooks')}
            </span>
            <Chip>{webhooksSummary}</Chip>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-900)' }}>
              {t('triggersTab.channelSlack')}
            </span>
            <Chip tone={slackEnabled ? 'on' : 'off'}>{slackEnabled ? t('common.on') : t('common.off')}</Chip>
          </div>
        </div>
      )}
      <Muted>{t('triggersTab.intro')}</Muted>
      <div style={{ height: 8 }} />

      <TriggerCard
        title={t('triggersTab.schedules')}
        blurb={t('triggersTab.schedulesBlurb')}
        summary={schedulesSummary}
        defaultOpen
      >
        <SchedulesSection onSummary={setSchedulesSummary} />
      </TriggerCard>

      <TriggerCard
        title={t('triggersTab.context')}
        blurb={t('triggersTab.contextBlurb')}
        summary={contextSummary}
      >
        <ContextSection onSummary={setContextSummary} />
      </TriggerCard>

      <TriggerCard
        title={t('triggersTab.webhooks')}
        blurb={t('triggersTab.webhooksBlurb')}
        summary={webhooksSummary}
      >
        <WebhooksSection onSummary={setWebhooksSummary} />
      </TriggerCard>

      <TriggerCard
        title={t('triggersTab.organisation')}
        blurb={t('triggersTab.organisationBlurb')}
        summary={orgSummary}
      >
        <OrgSection onSummary={setOrgSummary} />
      </TriggerCard>
    </Scroll>
  );
}
