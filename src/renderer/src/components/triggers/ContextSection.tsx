import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ContextRule, ContextTriggerConfig } from '@shared/triggers';
import { getContextTrigger, reconcileContextTrigger, setContextTrigger } from './api';
import {
  Callout, Field, Hint, IntervalPicker, Muted, PctField, SubCard, SubHeader, Toggle, type SaveStatus,
  fmtInterval, textareaStyle
} from './ui';
import { useRtl } from '@/i18n/useDirection';

/**
 * CONTEXT — the trigger that fires on an agent's own terminal filling up rather
 * than on the clock alone. Two rules, and they are not the same operation:
 * compaction SUMMARISES the context, clearing THROWS IT AWAY.
 */

const WRITE_DEBOUNCE_MS = 400;

/** The context rules' data: loaded once, patched optimistically, written through
 *  debounced. Moved out of ContextSection as it was (t-546) so the Pro Automations
 *  screen reuses it; the two never mount together (TriggersTab picks by skin). */
export function useContextTriggerConfig() {
  const [cfg, setCfg] = useState<ContextTriggerConfig | null>(null);
  // 'ok' while the cadence on screen is the one the timers are running (Ryan M2).
  const [save, setSave] = useState<SaveStatus>({ status: 'ok', reason: '' });
  /** The last cadence main CONFIRMED — the fallback when the reply carries nothing and
   *  the authoritative read cannot be reached either. */
  const confirmed = useRef<ContextTriggerConfig | null>(null);
  /** An older failure must never overwrite a newer edit. */
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    getContextTrigger().then((c) => { if (alive) { confirmed.current = c; setCfg(c); } }).catch(() => { /* defaults */ });
    return () => {
      alive = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  // Optimistic + debounced: the controls answer instantly, and a burst of typing
  // in the message box collapses into one write instead of one per keystroke.
  const commit = (next: ContextTriggerConfig) => {
    setCfg(next);
    setSave({ status: 'ok', reason: '' });
    // Ryan R2: the generation belongs to the EDIT, not to the dispatch. Allocated inside
    // the timeout below, it did not exist yet while a newer edit sat in the debounce — so
    // an older reply still looked current and wrote its rollback over the number the user
    // had just typed. Worse than a flicker: the newer save then only updated
    // `confirmed.current`, leaving the screen on the old cadence for good. Incrementing
    // here means a new edit invalidates every reply in flight the moment it is made.
    const ticket = (seq.current += 1);
    const current = () => ticket === seq.current;
    if (timer.current) clearTimeout(timer.current);
    // t-774 (4): the debounce and the optimism stay; the silence does not. On a refusal
    // the controls go back to the cadence main is actually firing on, because a number
    // that exists only on this screen is worse than an ugly one that is true.
    timer.current = setTimeout(() => {
      void setContextTrigger(next).then(async (reply) => {
        if (!current()) return;
        if (reply?.ok) { confirmed.current = reply.config; return; }
        if (reply?.config) {
          confirmed.current = reply.config;
          setCfg(reply.config);
          setSave({ status: 'failed', reason: reply.error ?? '' });
          return;
        }
        // Ryan M2: `null` means the call itself was lost, so it brought nothing back —
        // and leaving the new numbers on screen would state a cadence nobody holds. Go
        // and ask. `reconcileContextTrigger` answers null rather than the defaults, so
        // "could not find out" cannot be mistaken for "this is what is stored".
        const truth = await reconcileContextTrigger();
        if (!current()) return;
        if (truth) {
          confirmed.current = truth;
          setCfg(truth);
          setSave({ status: 'failed', reason: '' });
        } else {
          if (confirmed.current) setCfg(confirmed.current);
          setSave({ status: 'unknown', reason: '' });
        }
      });
    }, WRITE_DEBOUNCE_MS);
  };
  const patch = (key: 'compact' | 'clear', fields: Partial<ContextRule>) => {
    if (!cfg) return;
    commit({ ...cfg, [key]: { ...cfg[key], ...fields } });
  };

  return { cfg, patch, save };
}

/** The fixed pair's copy, in one place for the Office card and the Pro list/editor (t-546). */
export function useContextRuleCopy() {
  const { t } = useTranslation();
  return (which: 'compact' | 'clear') => (which === 'compact' ? {
    title: t('contextSection.compact'),
    blurb: t('contextSection.compactBlurb'),
    messageLabel: t('contextSection.extraFocus'),
    messageHint: t('contextSection.extraFocusHint'),
    messagePlaceholder: t('contextSection.extraFocusPlaceholder'),
    caution: undefined as ReactNode
  } : {
    title: t('contextSection.clear'),
    blurb: t('contextSection.clearBlurb'),
    messageLabel: t('contextSection.command'),
    messageHint: t('contextSection.commandHint'),
    messagePlaceholder: '/clear',
    caution: t('contextSection.clearCaution') as ReactNode
  });
}

/** One of the fixed pair, with the copy it has always had (t-546: shared with the
 *  Pro Automations screen). */
export function ContextRuleCard({ which, rule, onPatch }: {
  which: 'compact' | 'clear';
  rule: ContextRule;
  onPatch: (fields: Partial<ContextRule>) => void;
}) {
  const copy = useContextRuleCopy()(which);
  return (
    <RuleCard
      title={copy.title}
      blurb={copy.blurb}
      rule={rule}
      messageLabel={copy.messageLabel}
      messageHint={copy.messageHint}
      messagePlaceholder={copy.messagePlaceholder}
      caution={copy.caution}
      onPatch={onPatch}
    />
  );
}

export function ContextSection({ onSummary }: { onSummary?: (s: string) => void }) {
  const { t } = useTranslation();
  const { cfg, patch, save } = useContextTriggerConfig();

  useEffect(() => {
    if (!cfg) return;
    const on = [
      cfg.compact.enabled ? t('contextSection.compact') : null,
      cfg.clear.enabled ? t('contextSection.clear') : null
    ].filter(Boolean);
    onSummary?.(on.length ? on.join(' + ') : t('contextSection.bothOff'));
  }, [cfg, onSummary, t]);

  if (!cfg) return <Muted>{t('contextSection.loading')}</Muted>;

  return (
    <>
      {/* t-774 (4): the numbers above have just gone back to the cadence main is really
          firing on — this says why they moved. */}
      {save.status !== 'ok' && (
        <div data-context-save-note>
          <Callout tone="warn">
            {save.status === 'unknown' ? t('contextSection.saveUnknown') : t('contextSection.saveFailed')}
            {save.reason ? ' ' + save.reason : ''}
          </Callout>
        </div>
      )}
      <Muted>
        {t('contextSection.intro')}
      </Muted>
      <div style={{ height: 8 }} />

      <ContextRuleCard which="compact" rule={cfg.compact} onPatch={(fields) => patch('compact', fields)} />

      <ContextRuleCard which="clear" rule={cfg.clear} onPatch={(fields) => patch('clear', fields)} />
    </>
  );
}

function RuleCard({ title, blurb, rule, messageLabel, messageHint, messagePlaceholder, caution, onPatch }: {
  title: string;
  blurb: string;
  rule: ContextRule;
  messageLabel: string;
  messageHint: string;
  messagePlaceholder: string;
  caution?: ReactNode;
  onPatch: (fields: Partial<ContextRule>) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <SubCard>
      <SubHeader
        open={open}
        onToggle={() => setOpen((o) => !o)}
        title={title}
        sub={blurb}
        right={<Toggle on={rule.enabled} onClick={() => onPatch({ enabled: !rule.enabled })} />}
      />
      {/* The caution is always on screen — it is why this ships off — but it only
          goes coral once the destructive rule is actually armed. A red box over a
          switched-off setting is crying wolf. */}
      {caution && <Callout tone={rule.enabled ? 'warn' : 'note'}>{caution}</Callout>}
      {!open && (
        <Hint>
          {rule.enabled
            ? t('contextSection.hintEvery', { interval: fmtInterval(rule.everyMs), pct: rule.minContextPct })
            : t('contextSection.off')}
        </Hint>
      )}
      {open && <RuleEditor rule={rule} messageLabel={messageLabel} messageHint={messageHint} messagePlaceholder={messagePlaceholder} onPatch={onPatch} />}
    </SubCard>
  );
}

/** A context rule's fields: cadence, the two bars, the message. No delete: the pair is
 *  fixed. t-546: moved out of RuleCard as it was, for the Pro detail panel. */
export function RuleEditor({ rule, messageLabel, messageHint, messagePlaceholder, onPatch }: {
  rule: ContextRule;
  messageLabel: string;
  messageHint: string;
  messagePlaceholder: string;
  onPatch: (fields: Partial<ContextRule>) => void;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  return (
    <div style={{ marginTop: 4 }}>
      <Field label={t('contextSection.noSoonerThan')}>
        {/* Main clamps a context cadence to 1 minute … 24 hours, so the
            picker offers exactly that range and never labels a value it
            cannot actually store. */}
        <IntervalPicker
          value={rule.everyMs}
          onChange={(everyMs) => onPatch({ everyMs })}
          minMs={60_000}
          maxMs={86_400_000}
        />
      </Field>
      <Field label={t('contextSection.contextBar')}>
        <PctField value={rule.minContextPct} onChange={(minContextPct) => onPatch({ minContextPct })} />
        <Hint>{t('contextSection.contextBarHint')}</Hint>
      </Field>
      <Field label={t('contextSection.bigWindows')}>
        <PctField
          value={rule.minContextPctLargeWindow}
          onChange={(minContextPctLargeWindow) => onPatch({ minContextPctLargeWindow })}
        />
        <Hint>{t('contextSection.bigWindowsHint')}</Hint>
      </Field>
      <Field label={messageLabel}>
        <textarea
          dir={rtl ? 'auto' : undefined}
          value={rule.message}
          onChange={(e) => onPatch({ message: e.target.value })}
          rows={3}
          placeholder={messagePlaceholder}
          style={textareaStyle}
        />
        <Hint>{messageHint}</Hint>
      </Field>
    </div>
  );
}
