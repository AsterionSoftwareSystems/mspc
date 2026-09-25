import { useState, useEffect, useRef, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { clearProviderKey } from './providerKeyFlow';
import type { HarnessConfig, AgentProvider } from '@/store/config';
import { PixelButton } from './PixelButton';
import { ProviderLogo } from './ProviderLogo';
import { OSS_BLOG_LINKS } from '@shared/ossModels';
import { useStore } from '@/store/store';
import { mirrorProviderSetting, noteAfter, normalised, type ProviderMap } from '@/design/providerSettingMirror';
import { createMirrorSequence } from '@/design/mirrorSequence';

/**
 * AiEnginesSettings — the v0.3.1 per-provider config surface for the BYOK CLI
 * engines (OpenCode · Crush · pi.dev · Qwen). Two stores by what the datum is:
 *  - API keys → WRITE-ONLY in the secret broker (`providerKey:*` IPC). Keyed by the
 *    BACKEND model-provider (anthropic/openai/…). The field shows only set/not-set;
 *    the plaintext is never read back to the renderer (materialized MAIN-only at spawn).
 *  - Local base-URL + default model → HarnessConfig (`providerBaseUrls` /
 *    `providerDefaultModels`), keyed by CLI provider. Non-secret; normal config save.
 * See hive/shared/cli-agents/settings-ui-schema.md.
 */

/** Backend model-providers whose keys the CLIs read from standard env vars. Must
 *  match BACKEND_KEY_ENV in src/main/index.ts. */
const BACKENDS: Array<{ id: string; label: string; envVar: string }> = [
  { id: 'anthropic', label: 'Anthropic', envVar: 'ANTHROPIC_API_KEY' },
  { id: 'openai', label: 'OpenAI', envVar: 'OPENAI_API_KEY' },
  { id: 'google', label: 'Google · Gemini', envVar: 'GEMINI_API_KEY' },
  { id: 'openrouter', label: 'OpenRouter', envVar: 'OPENROUTER_API_KEY' },
  { id: 'groq', label: 'Groq', envVar: 'GROQ_API_KEY' }
];

/** CLI engines that take a per-provider local base-URL + default model. `hintKey` is the
 *  placeholder's description (`aiEngines.hint*`, t-590 S9): the words translate, the URL,
 *  'Ollama' and 'models.json' stay verbatim in every locale. */
const CLIS: Array<{ id: AgentProvider; label: string; hintKey: string }> = [
  { id: 'opencode', label: 'OpenCode', hintKey: 'aiEngines.hintOpencode' },
  { id: 'crush', label: 'Crush', hintKey: 'aiEngines.hintProxy' },
  { id: 'pi', label: 'Pi', hintKey: 'aiEngines.hintPi' },
  { id: 'qwen', label: 'Qwen', hintKey: 'aiEngines.hintProxy' }
];

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '6px 8px 4px',
  background: 'var(--cth-paper-100)',
  border: 'none',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
  fontFamily: 'var(--cth-font-ui)',
  fontSize: 13,
  color: 'var(--cth-ink-900)',
  outline: 'none'
};
const labelStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)',
  fontSize: 8,
  lineHeight: '12px',
  color: 'var(--cth-ink-700)',
  textTransform: 'uppercase'
};
const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
  color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 2
};
const linkStyle: CSSProperties = { color: 'var(--cth-ink-900)', textDecoration: 'underline', cursor: 'pointer' };

export function AiEnginesSettings({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  // Keep the global "OpenAI key present" signal (boolean only) live so the Talk
  // button's missing-key warning clears the instant the user saves their OpenAI key
  // here — without it the gate only refreshes on next app start. apikey:openai is
  // the same key the Realtime mint reads; saving/clearing it flips the gate.
  const setHasOpenAiKey = useStore((s) => s.setHasOpenAiKey);
  // Which backends already have a key stored (boolean only — never the value).
  const [hasKey, setHasKey] = useState<Record<string, boolean>>({});
  const [draftKey, setDraftKey] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  // Base-URL + default-model drafts, seeded from config.
  const [baseUrls, setBaseUrls] = useState<Partial<Record<AgentProvider, string>>>(
    config.providerBaseUrls ?? {}
  );
  const [models, setModels] = useState<Partial<Record<AgentProvider, string>>>(
    config.providerDefaultModels ?? {}
  );

  /** Kept apart from `note` on purpose: that one is keyed by BACKEND id (anthropic, openai…)
   *  and this by CLI id (opencode, crush…). The two sets are disjoint today, so sharing one
   *  map would work and would collide silently the first time they were not. */
  const [fieldNote, setFieldNote] = useState<Partial<Record<AgentProvider, string>>>({});
  /** R2 (Angela, phase-3 first-pass): one sequence PER FIELD. Two quick edits of the same field
   *  race, and here the loser carries a VALUE: a slow refused write can re-read the pre-edit
   *  value and put it back on screen after a later write already stored the new one — screen and
   *  disk disagreeing, silently, which is the defect this card removes. Held in a ref so a
   *  re-render never hands out a fresh counter. */
  const sequences = useRef(new Map<string, ReturnType<typeof createMirrorSequence>>());
  const sequenceFor = (key: string) => {
    const existing = sequences.current.get(key);
    if (existing) return existing;
    const made = createMirrorSequence();
    sequences.current.set(key, made);
    return made;
  };

  // Reseed set/not-set flags on mount (write-only — only the boolean is fetched).
  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, boolean> = {};
      for (const b of BACKENDS) {
        try { out[b.id] = await window.cth.providerKeyHas(b.id); } catch { out[b.id] = false; }
      }
      if (alive) setHasKey(out);
    })();
    return () => { alive = false; };
  }, []);

  const saveKey = async (backend: string) => {
    const key = (draftKey[backend] ?? '').trim();
    if (!key) return;
    try {
      const r = await window.cth.providerKeySet({ backend, key });
      if (r.ok) {
        setHasKey((s) => ({ ...s, [backend]: true }));
        setDraftKey((s) => ({ ...s, [backend]: '' }));
        setNote((s) => ({ ...s, [backend]: t('aiEngines.saved') }));
        // OpenAI key gates Talk — mirror presence to the store so the warning clears now.
        if (backend === 'openai') setHasOpenAiKey(true);
      } else setNote((s) => ({ ...s, [backend]: r.error ?? t('aiEngines.failed') }));
    } catch (e) { setNote((s) => ({ ...s, [backend]: e instanceof Error ? e.message : String(e) })); }
  };
  /** t-771: this used to set hasKey false unconditionally and swallow the rejection,
   *  ten lines below a saveKey that checks `r.ok`. A key we could not delete is a key
   *  that is still stored, so the screen may not say it is gone until main confirms. */
  const clearKey = async (backend: string) => {
    const outcome = await clearProviderKey(
      () => window.cth.providerKeyClear(backend),
      t('aiEngines.cleared'),
      t('aiEngines.failed')
    );
    setHasKey((s) => ({ ...s, [backend]: !outcome.cleared }));
    setNote((s) => ({ ...s, [backend]: outcome.note }));
    // OpenAI key gates Talk — only a confirmed clear disables Talk.
    if (backend === 'openai' && outcome.cleared) setHasOpenAiKey(false);
  };

  /** t-773 phase 3: both of these awaited updateConfig inside a try whose catch was empty,
   *  under a `set…(next)` that had already put the typed value on screen — so a refused save
   *  left a base URL or a model id showing that was never stored, with nothing said, and the
   *  next agent spawned against the old one.
   *
   *  On a refusal the field now RETURNS TO WHAT IS PERSISTED, which has to be re-read: the
   *  rejection carries an Error, not the config.
   *
   *  HOW THAT BECOMES VISIBLE — and this took three rounds of Kelly's mutants to get right, each
   *  one finding the same property one line further up:
   *
   *    S7/S9  a `fieldRevision` counter bumped on refusal. Deleting the bump kept every test
   *           green while the input went on showing the rejected text.
   *    S10    the counter replaced by a key derived from the value. Deleting the OPTIMISTIC
   *           `setBaseUrls(next)` did the same, because it was what made the key change at all.
   *
   *  Each fix left a different pair of writes that had to agree by hand, so each had a hole in
   *  the half nobody pinned. The cause underneath all three was that these inputs were
   *  UNCONTROLLED, which is what made "put the field back" something the component had to
   *  arrange rather than something React does.
   *
   *  So they are controlled now. The box renders the state and nothing else: `apply(persisted)`
   *  puts the stored value back and it is on screen because that IS the rendering rule. No
   *  counter, no remount key, no optimistic write — nothing left that has to agree with
   *  anything. `onChange` holds what is being typed and the save still happens on blur. */
  const applyOutcome = (
    id: AgentProvider,
    outcome: Awaited<ReturnType<typeof mirrorProviderSetting>>,
    apply: (value: string | undefined) => void
  ): void => {
    // R1 (Angela, phase-3 first-pass): a landed save must CLEAR the warning. `fieldNote` had one
    // writer and no eraser, so a refusal followed by a successful re-save left "Not saved" sitting
    // next to a value that was now on disk, until the view unmounted. Deterministic, and exactly
    // the class of lie this card is about — only pointing the other way.
    // R1: what the warning says next is `noteAfter`'s decision, so refused-then-mirrored is a
    // sequence a test can run rather than a shape a regex can look for.
    setFieldNote((n) => ({ ...n, [id]: noteAfter(outcome, n[id], (k, cause) => t(k, { cause })) }));
    // t-820 (mine, from the phase-3 gate): the SUCCESS path used to `return` here and apply
    // nothing, so the happy path was the one that lied. The inputs are controlled, so the state
    // holds what was TYPED while the save writes `value.trim()`: typing "  x  " and blurring
    // stored `x` and left `  x  ` on screen, permanently, with no warning — the same
    // screen-disagrees-with-disk defect this pilot exists to remove, pointing the other way.
    //
    // The rule is structural rather than a list of states: an outcome that CARRIES a measured
    // value applies it, and `unknown` carries none because it has no `persisted` field at all.
    // That is the card's own invariant ("an unknown must not share a representation with a
    // measured value") used as the apply rule, so a fourth state cannot be added without
    // deciding this question.
    if (outcome.state === 'unknown') return;
    apply(outcome.persisted);
  };

  const saveBaseUrl = async (id: AgentProvider, value: string) => {
    const next: ProviderMap = { ...normalised(baseUrls), [id]: value.trim() || undefined };
    const ticket = sequenceFor(`providerBaseUrls:${id}`).issue();
    const outcome = await mirrorProviderSetting(next, {
      write: (patch) => window.cth.updateConfig({ providerBaseUrls: patch }),
      read: () => window.cth.getConfig(),
      configKey: 'providerBaseUrls',
      field: id
    });
    if (!sequenceFor(`providerBaseUrls:${id}`).accepts(ticket)) return;
    applyOutcome(id, outcome, (v) => setBaseUrls((m) => ({ ...m, [id]: v })));
  };
  const saveModel = async (id: AgentProvider, value: string) => {
    const next: ProviderMap = { ...normalised(models), [id]: value.trim() || undefined };
    const ticket = sequenceFor(`providerDefaultModels:${id}`).issue();
    const outcome = await mirrorProviderSetting(next, {
      write: (patch) => window.cth.updateConfig({ providerDefaultModels: patch }),
      read: () => window.cth.getConfig(),
      configKey: 'providerDefaultModels',
      field: id
    });
    if (!sequenceFor(`providerDefaultModels:${id}`).accepts(ticket)) return;
    applyOutcome(id, outcome, (v) => setModels((m) => ({ ...m, [id]: v })));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={headStyle}>{t('aiEngines.providers')}</div>
        <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: '18px' }}>
          {t('aiEngines.providersDesc')}
        </div>
      </div>

      {/* Backend API keys (write-only) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={headStyle}>{t('aiEngines.apiKeys')}</div>
        {BACKENDS.map((b) => (
          <div key={b.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={labelStyle}>
              {b.label} {hasKey[b.id] ? `· ${t('aiEngines.setCheck')}` : ''} <span style={{ opacity: 0.6 }}>({b.envVar})</span>
            </label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="password"
                autoComplete="off"
                placeholder={hasKey[b.id] ? t('aiEngines.keyStoredPlaceholder') : t('aiEngines.keyPlaceholder', { label: b.label })}
                value={draftKey[b.id] ?? ''}
                onChange={(e) => setDraftKey((s) => ({ ...s, [b.id]: e.target.value }))}
                style={inputStyle}
              />
              <PixelButton variant="secondary" size="sm" onClick={() => saveKey(b.id)}>{t('common.save')}</PixelButton>
              {hasKey[b.id] && (
                <PixelButton variant="secondary" size="sm" onClick={() => clearKey(b.id)}>{t('common.delete')}</PixelButton>
              )}
            </div>
            {note[b.id] && <div style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{note[b.id]}</div>}
          </div>
        ))}
      </div>

      {/* Per-CLI local endpoint + default model */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={headStyle}>{t('aiEngines.localEndpoint')}</div>
        {CLIS.map((c) => (
          <div key={c.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 6 }}>
              <ProviderLogo provider={c.id} size={12} /> {c.label}
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                placeholder={t('aiEngines.baseUrlPlaceholder', { hint: t(c.hintKey) })}
                value={baseUrls[c.id] ?? ''}
                onChange={(e) => setBaseUrls((m) => ({ ...m, [c.id]: e.target.value }))}
                onBlur={(e) => saveBaseUrl(c.id, e.target.value)}
                style={inputStyle}
              />
              <input
                placeholder={t('aiEngines.defaultModelPlaceholder')}
                value={models[c.id] ?? ''}
                onChange={(e) => setModels((m) => ({ ...m, [c.id]: e.target.value }))}
                onBlur={(e) => saveModel(c.id, e.target.value)}
                style={{ ...inputStyle, maxWidth: 220 }}
              />
            </div>
            {/* t-773 phase 3: the reason a refused save gives. `role="alert"` so it is not a
                colour change only — this is the same surface the key rows above already use. */}
            {fieldNote[c.id] && (
              <div data-ai-engine-note={c.id} role="alert"
                style={{ fontSize: 11, color: 'var(--cth-status-warning, #b26a00)' }}>{fieldNote[c.id]}</div>
            )}
          </div>
        ))}
        {/* Local-setup guides (ondev-c part-3) — link the two how-to blogs. */}
        <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: '17px' }}>
          {t('aiEngines.runningOpenModels')}{' '}
          <a
            href={OSS_BLOG_LINKS.openModels}
            onClick={(e) => { e.preventDefault(); void window.cth.openExternal(OSS_BLOG_LINKS.openModels); }}
            className="cth-hoverable"
            style={linkStyle}
          >{t('aiEngines.runOnOpenModels')}</a>
          {' '}·{' '}
          <a
            href={OSS_BLOG_LINKS.macMini}
            onClick={(e) => { e.preventDefault(); void window.cth.openExternal(OSS_BLOG_LINKS.macMini); }}
            className="cth-hoverable"
            style={linkStyle}
          >{t('aiEngines.setUpMacMini')}</a>.
        </div>
      </div>

      {/* Unsandboxed-in-auto caveat (Pam guardrail #6) */}
      <div style={{
        fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: '17px',
        padding: 8, boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', background: 'var(--cth-paper-100)'
      }}>
        {t('aiEngines.autoModeCaveat')}
      </div>
    </div>
  );
}
