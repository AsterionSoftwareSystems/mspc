import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { useStore } from '@/store/store';
import { TRIGGER_MODES, type TriggerMode, type WebhookTriggerDraft, type WebhookTriggerView } from '@shared/triggers';
import { revokeOutcome } from './revokeFlow';
import {
  deleteWebhook, generateWebhookSecret, listWebhooks, newWebhook, saveWebhooks,
  webhooksStatus, type WebhooksStatus
} from './api';
import {
  Callout, Field, Hint, MiniButton, ModePicker, Muted, SecretField, SubCard, SubHeader,
  Toggle, inputStyle
} from './ui';

// LAZY on purpose (t-384): JsonEditor is the only live consumer of the second
// editor stack (@uiw/react-codemirror + @codemirror/* + @lezer/*, ~0.87 MB), and
// it only mounts once "edit schema" is pressed. A static import here put all of
// it in the initial chunk every boot parses. The fallback is the editor's own box
// (same 180px, ground and hairline) so nothing jumps when it lands.
const JsonEditor = lazy(() => import('./JsonEditor').then((m) => ({ default: m.JsonEditor })));
const JSON_EDITOR_FALLBACK = (
  <div style={{ height: 180, background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)' }} />
);

/**
 * WEBHOOKS — one inbound HTTP endpoint per caller. Several share one port and
 * one tunnel and are told apart by the id in the path, so the URL you hand out
 * is per endpoint, never the tunnel root.
 *
 * The list lives in the store, not here. Settings → Connections edits the same
 * endpoints off the same mirror, so a save on either surface repaints the other
 * with no refetch — two local copies would drift the moment either one wrote.
 *
 * MIRROR-THEN-PERSIST: keystroke edits (a name) update the mirror only, so the
 * other surface stays live while you type without a disk write per character;
 * everything discrete (toggle, mode, schema, add, delete) persists on the spot.
 */

const STATUS_POLL_MS = 5000;

/** The webhook endpoints (the store mirror Settings → Connections shares), the
 *  server's reachability, and the write-through helpers. Moved out of
 *  WebhooksSection as they were (t-546) for the Pro Automations screen; the two
 *  never mount together (TriggersTab picks by skin), so the poll runs once. */
export function useWebhooks() {
  const hooks = useStore((s) => s.webhookTriggers);
  const setHooks = useStore((s) => s.setWebhookTriggers);
  const [status, setStatus] = useState<WebhooksStatus>({ running: false, endpoints: [] });
  const [minting, setMinting] = useState(false);
  // t-771: a revoke that did not land has to say so somewhere the operator looks.
  const [revokeNote, setRevokeNote] = useState('');
  const { t: tr } = useTranslation();

  useEffect(() => {
    let alive = true;
    // App seeds the mirror from getConfig() at boot, and both editing surfaces
    // keep it current — so this read only covers the case where it was never
    // seeded. Adopting unconditionally could clobber an edit being typed in
    // Settings right now.
    if (useStore.getState().webhookTriggers.length === 0) {
      void listWebhooks().then((l) => {
        if (alive && l && useStore.getState().webhookTriggers.length === 0) setHooks(l);
      });
    }
    const poll = () => { void webhooksStatus().then((s) => { if (alive) setStatus(s); }); };
    poll();
    const timer = setInterval(poll, STATUS_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [setHooks]);

  /** Update the shared mirror; optionally write it through. Main sanitises what
   *  it stores (it will not enable a secretless endpoint), so we adopt its
   *  answer when it comes back rather than assuming ours was accepted. */
  const apply = (next: WebhookTriggerDraft[], persist = true) => {
    setHooks(next);
    if (!persist) return;
    void saveWebhooks(next).then((canonical) => { if (canonical) setHooks(canonical); });
  };
  const patch = (id: string, fields: Partial<WebhookTriggerView>, persist = true) =>
    apply(hooks.map((w) => (w.id === id ? { ...w, ...fields } : w)), persist);

  /** t-771: no optimistic removal. The row leaves only once main confirms the
   *  endpoint stopped answering; otherwise we adopt what is really persisted and
   *  say why, because a vanished row is the operator's evidence the URL is dead. */
  const remove = (id: string) => {
    setRevokeNote('');
    void deleteWebhook(id).then((reply) => {
      const outcome = revokeOutcome(hooks, id, reply, '', tr('webhooksSection.revokeFailed'));
      setHooks(outcome.hooks);
      setRevokeNote(outcome.note);
    });
  };

  const add = async () => {
    setMinting(true);
    try {
      const fresh = newWebhook(secret0(await generateWebhookSecret()), hooks.length);
      // t-787: main answers with `hasSecret`, never the secret, so the ONE moment this
      // secret can be shown is now. Kept in the store rather than in this component so
      // the other surface (Settings -> Connections) shows the same fresh endpoint.
      useStore.getState().rememberMintedSecret(fresh.id, fresh.secret ?? '');
      apply([...hooks, fresh]);
    } finally {
      setMinting(false);
    }
  };

  const urlFor = (id: string) => status.endpoints.find((e) => e.id === id)?.url ?? '';

  return { hooks, status, minting, patch, remove, add, urlFor, revokeNote };
}

/** A mint that failed comes back empty; `newWebhook` still wants a string, and main refuses to
 *  enable a secretless endpoint, so an empty one is visible and harmless rather than silent. */
const secret0 = (s: string): string => (typeof s === 'string' ? s : '');

/** "add webhook" and its hint (t-546: shared with the Pro Automations screen). */
export function AddWebhookButton({ minting, onAdd }: { minting: boolean; onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ marginTop: 8 }}>
      <PixelButton variant="secondary" size="sm" onClick={onAdd} disabled={minting}>
        {minting ? t('webhooksSection.minting') : t('webhooksSection.addWebhook')}
      </PixelButton>
      <Hint>{t('webhooksSection.newEndpointHint')}</Hint>
    </div>
  );
}

export function WebhooksSection({ onSummary }: { onSummary?: (s: string) => void }) {
  const { t } = useTranslation();
  const { hooks, status, minting, patch, remove, add, urlFor, revokeNote } = useWebhooks();

  useEffect(() => {
    onSummary?.(hooks.length === 0 ? t('webhooksSection.summaryNone') : t('webhooksSection.summary', { count: hooks.length, state: status.running ? t('webhooksSection.live') : t('webhooksSection.offline') }));
  }, [hooks, status.running, onSummary, t]);

  return (
    <>
      <Muted>
        {t('webhooksSection.intro')}
      </Muted>
      <div style={{ height: 8 }} />

      {/* t-771 (Ryan M3): the failed-revoke warning has to be RENDERED, not merely
          returned by the hook — an endpoint that is still answering while the
          operator believes it revoked is the whole point of the message. */}
      {revokeNote && <div data-webhook-revoke-note><Callout tone="warn">{revokeNote}</Callout></div>}
      {hooks.length === 0 && <Muted>{t('webhooksSection.noEndpoints')}</Muted>}
      {hooks.map((w) => (
        <WebhookRow
          key={w.id}
          hook={w}
          url={urlFor(w.id)}
          serverRunning={status.running}
          onPatch={(fields, persist) => patch(w.id, fields, persist)}
          onDelete={() => remove(w.id)}
        />
      ))}

      <AddWebhookButton minting={minting} onAdd={() => { void add(); }} />
    </>
  );
}

/* ─────────────────────────────── one endpoint ────────────────────────────── */

export function WebhookRow({ hook, url, serverRunning, onPatch, onDelete }: {
  hook: WebhookTriggerView;
  url: string;
  serverRunning: boolean;
  onPatch: (fields: Partial<WebhookTriggerView>, persist?: boolean) => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <SubCard>
      <WebhookRowHeader hook={hook} url={url} serverRunning={serverRunning} open={open} onToggleOpen={() => setOpen((o) => !o)} onPatch={onPatch} />
      {/* A closed row keeps no revealed secret and no half-edited schema on screen:
          the editor (and its state) exists only while the row is open. */}
      {open && <WebhookEditor hook={hook} url={url} serverRunning={serverRunning} onPatch={onPatch} onDelete={onDelete} />}
    </SubCard>
  );
}

/** An endpoint's header line: name, "mode · reachability", and its on/off. t-546:
 *  shared with the Pro Automations list. */
export function WebhookRowHeader({ hook, url, serverRunning, open, onToggleOpen, onPatch }: {
  hook: WebhookTriggerView;
  url: string;
  serverRunning: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onPatch: (fields: Partial<WebhookTriggerView>, persist?: boolean) => void;
}) {
  const { t } = useTranslation();
  const modeMeta = TRIGGER_MODES.find((m) => m.value === hook.mode);
  const modeLabel = modeMeta ? t(modeMeta.labelKey) : hook.mode;
  return (
    <SubHeader
      open={open}
      onToggle={onToggleOpen}
      title={hook.name || t('webhooksSection.unnamed')}
      sub={<>{modeLabel} · {url ? t('webhooksSection.reachable') : serverRunning ? t('webhooksSection.noUrlYet') : t('webhooksSection.serverOffline')}</>}
      right={<Toggle on={hook.enabled} onClick={() => onPatch({ enabled: !hook.enabled })} />}
    />
  );
}

/** An endpoint's editor: name, its URL, its secret, trust, the body schema, delete
 *  (confirmed). t-546: moved out of WebhookRow as it was, for the Pro detail panel. */
export function WebhookEditor({ hook, url, serverRunning, onPatch, onDelete }: {
  hook: WebhookTriggerView;
  url: string;
  serverRunning: boolean;
  onPatch: (fields: Partial<WebhookTriggerView>, persist?: boolean) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const minted = useStore((s) => s.mintedWebhookSecrets[hook.id]);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState<'url' | 'secret' | null>(null);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [schemaText, setSchemaText] = useState(hook.schema);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaSaved, setSchemaSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-opening the schema editor starts from what is actually stored.
  useEffect(() => {
    if (!schemaOpen) return;
    setSchemaText(hook.schema);
    setSchemaError(null);
    setSchemaSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaOpen]);

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  const copy = (what: 'url' | 'secret', text: string) => {
    void window.cth.copyToClipboard(text).catch(() => { /* noop */ });
    setCopied(what);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 1300);
  };

  const saveSchema = () => {
    try {
      JSON.parse(schemaText);
    } catch (e) {
      // Never persist a schema that cannot be parsed — a broken one would lock
      // the caller out of their own endpoint with nothing on screen to say why.
      setSchemaError(e instanceof Error ? e.message : String(e));
      return;
    }
    setSchemaError(null);
    onPatch({ schema: schemaText });
    setSchemaSaved(true);
    setTimeout(() => setSchemaSaved(false), 1300);
  };

  return (
      <div style={{ marginTop: 4 }}>
        <Field label={t('webhooksSection.name')}>
          {/* Mirror while typing, write through on blur. */}
          <input
            value={hook.name}
            onChange={(e) => onPatch({ name: e.target.value }, false)}
            onBlur={() => onPatch({ name: hook.name })}
            placeholder={t('webhooksSection.namePlaceholder')}
            style={inputStyle}
          />
        </Field>

        <Field label={t('webhooksSection.postTo')}>
          {url ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{
                flex: 1, minWidth: 0, padding: '4px 6px',
                background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                fontFamily: 'var(--cth-font-mono)', fontSize: 11, lineHeight: '15px',
                color: 'var(--cth-ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
              }}>{url}</span>
              <MiniButton onClick={() => copy('url', url)} tone={copied === 'url' ? 'good' : 'plain'}>
                {copied === 'url' ? `${t('common.copy')} ✓` : t('common.copy')}
              </MiniButton>
            </div>
          ) : (
            <Hint>
              {serverRunning
                ? t('webhooksSection.noAddressYet')
                : t('webhooksSection.serverNotListening')}
            </Hint>
          )}
        </Field>

        <Field label={t('webhooksSection.secret')}>
          {/* t-787: the stored secret never crosses to this process, so the only one that can
              be shown is one minted in this session. An input bound to an absent value plus a
              live Copy button was worse than saying nothing: it reads as "this endpoint has no
              secret", which is a different and alarming fact. */}
          {minted ? (
            <>
              <SecretField
                value={minted}
                revealed={revealed}
                onReveal={() => setRevealed((r) => !r)}
                onCopy={() => copy('secret', minted)}
                copied={copied === 'secret'}
              />
              <Hint>{t('webhooksSection.secretHint')}</Hint>
            </>
          ) : (
            <Hint>{t('webhooksSection.secretStored')}</Hint>
          )}
        </Field>

        <Field label={t('webhooksSection.trust')}>
          <ModePicker value={hook.mode} onChange={(mode: TriggerMode) => onPatch({ mode })} />
        </Field>

        <Field label={t('webhooksSection.bodySchema')}>
          {!schemaOpen && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <MiniButton onClick={() => setSchemaOpen(true)}>{t('webhooksSection.editSchema')}</MiniButton>
              <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                {t('webhooksSection.schemaDesc')}
              </span>
            </div>
          )}
          {schemaOpen && (
            <>
              <Suspense fallback={JSON_EDITOR_FALLBACK}>
                <JsonEditor value={schemaText} onChange={(v) => { setSchemaText(v); setSchemaError(null); }} />
              </Suspense>
              {schemaError && <Callout>{t('webhooksSection.notValidJson', { error: schemaError })}</Callout>}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                <PixelButton variant="primary" size="sm" onClick={saveSchema}>
                  {schemaSaved ? t('webhooksSection.saved') : t('webhooksSection.saveSchema')}
                </PixelButton>
                <PixelButton variant="ghost" size="sm" onClick={() => setSchemaOpen(false)}>{t('common.close')}</PixelButton>
              </div>
            </>
          )}
        </Field>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 }}>
          <span style={{ flex: 1 }} />
          {!confirmDelete && <MiniButton tone="danger" onClick={() => setConfirmDelete(true)}>{t('common.delete')}</MiniButton>}
          {confirmDelete && (
            <>
              <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('webhooksSection.sure')}</span>
              <MiniButton tone="danger" onClick={onDelete}>{t('webhooksSection.deleteIt')}</MiniButton>
              <MiniButton onClick={() => setConfirmDelete(false)}>{t('webhooksSection.keep')}</MiniButton>
            </>
          )}
        </div>
      </div>
  );
}
