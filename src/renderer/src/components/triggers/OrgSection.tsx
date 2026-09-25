import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import type { OrgTriggerConfig, TriggerMode } from '@shared/triggers';
import { getOrgTrigger, setOrgTrigger as persistOrgTrigger } from './api';
import { Callout, Field, Hint, MiniButton, ModePicker, SecretField, Toggle } from './ui';

/**
 * ORGANISATION — peer messaging between teammates' clone nodes.
 *
 * Configuration only. There is no transport service yet, so a key saved here
 * starts nothing; it is the setting the service will read once it exists. The
 * copy says exactly that rather than implying a connection.
 *
 * Renders off the store mirror that Settings → Connections also renders off, and
 * follows the same mirror-then-persist rule: typing the key updates the mirror
 * (so Settings stays live) and commits on blur; the toggle and the trust mode
 * persist on the spot.
 */
/** The organisation setting (the store mirror Settings shares) and its
 *  mirror-then-persist writer. Moved out of OrgSection as it was (t-546) for the
 *  Pro Automations screen's row toggle. */
export function useOrgTrigger() {
  const cfg = useStore((s) => s.orgTrigger);
  const mirror = useStore((s) => s.setOrgTrigger);
  const setEnteredDraft = useStore((s) => s.setEnteredOrgKey);

  // t-829: adopt unconditionally. The old version skipped the fetch when the mirror already held
  // a key, to avoid clobbering one being typed in Settings — a precaution that only existed
  // because the typed key and the stored state shared a field. They do not any more: this fetch
  // carries presence and settings, `enteredOrgKey` carries what is being typed, and neither can
  // overwrite the other. Answering with the freshest disk state is now simply correct.
  useEffect(() => { void getOrgTrigger().then((view) => { if (view) mirror(view); }); }, [mirror]);

  /**
   * Persist a change to the SETTINGS, never to the key.
   *
   * The patch deliberately omits `apiKey`, and `org:setTrigger` keeps the stored one when it is
   * omitted (`typeof p.apiKey === 'string' ? … : current.apiKey`). So a renderer that no longer
   * holds the key cannot erase it by toggling a switch — the same omission-is-not-deletion rule
   * `redactConfig` is built on, now load-bearing on the write leg too.
   */
  const apply = (patch: Partial<Omit<OrgTriggerConfig, 'apiKey'>>, persist = true) => {
    mirror({ ...cfg, ...patch });
    // A refused write answers `null`: keep the optimistic mirror rather than invent a state.
    if (persist) void persistOrgTrigger(patch).then((view) => { if (view) mirror(view); });
  };

  /** Save the key the operator typed. The answer carries presence, which is what the mirror holds. */
  const saveKey = (apiKey: string) => { void persistOrgTrigger({ apiKey }).then((view) => { if (view) mirror(view); }); };
  /**
   * The one path that DELETES. t-829 O2 made whitespace a no-op and an empty buffer never reaches
   * the door, which closed the accidental route to deletion — and with it the only route there
   * was, since before this card emptying the box cleared the key. An explicit act restores the
   * capability without restoring the accident: `{ apiKey: '' }` is a PRESENT empty string, which
   * is the one thing main trims to nothing and stores.
   */
  const removeKey = () => { setEnteredDraft(''); saveKey(''); };

  return { cfg, apply, saveKey, removeKey };
}

export function OrgSection({ onSummary }: { onSummary?: (s: string) => void }) {
  const { t } = useTranslation();
  const { cfg, apply, saveKey, removeKey } = useOrgTrigger();
  const entered = useStore((s) => s.enteredOrgKey);
  const setEntered = useStore((s) => s.setEnteredOrgKey);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    onSummary?.(!cfg.hasApiKey ? t('orgSection.noKey') : cfg.enabled ? t('common.on') : t('common.off'));
  }, [cfg, onSummary, t]);

  // PRESENCE, not the value. After a reload `entered` is empty and `hasApiKey` is still true:
  // a key IS set, this renderer simply cannot read it back.
  const hasKey = cfg.hasApiKey;
  const storedElsewhere = hasKey && entered === '';

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ flex: 1, fontSize: 12, color: 'var(--cth-ink-700)' }}>
          {t('orgSection.acceptMessages')}
        </span>
        <Toggle on={cfg.enabled} onClick={() => apply({ enabled: !cfg.enabled })} />
      </div>

      <Field label={t('orgSection.key')}>
        <SecretField
          value={entered}
          revealed={revealed}
          onReveal={() => setRevealed((r) => !r)}
          placeholder={storedElsewhere ? t('orgSection.keySetPlaceholder') : t('orgSection.keyPlaceholder')}
          onChange={setEntered}
          // t-829 O2 (god's ruling): a buffer of only spaces is TYPED NOTHING, not a delete.
          // `''` reaches main as a present string and main trims it, so saving whitespace would
          // CLEAR the stored key — a destructive act arrived at by walking away from a field.
          // Deleting stays an explicit action.
          onBlur={() => { if (entered.trim() !== '') saveKey(entered); }}
        />
        <Hint>{storedElsewhere ? t('orgSection.keySetHint') : t('orgSection.cloneNodeBlurb')}</Hint>
        {/* Only when there IS one to remove: a button offering to delete nothing is a lie about
            state, and this is the surface whose whole job this card is to make truthful. No
            confirm — it is reversible by typing another key, and a modal for a reversible act
            trains people to dismiss modals. */}
        {hasKey && (
          <MiniButton onClick={removeKey}>{t('orgSection.removeKey')}</MiniButton>
        )}
      </Field>

      <Field label={t('orgSection.trust')}>
        <ModePicker value={cfg.mode} onChange={(mode: TriggerMode) => apply({ mode })} />
      </Field>

      <Callout tone="note">
        {t('orgSection.settingsOnly')}
      </Callout>

      {cfg.enabled && !hasKey && (
        <Callout>{t('orgSection.noKeyWarning')}</Callout>
      )}
    </>
  );
}
