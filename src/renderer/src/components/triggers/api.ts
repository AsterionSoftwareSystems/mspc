import {
  DEFAULT_CONTEXT_TRIGGER,
  DEFAULT_TRIGGER_MODE,
  DEFAULT_WEBHOOK_SCHEMA,
  type ContextRule,
  type ContextTriggerConfig,
  type OrgTriggerConfig,
  type WebhookTriggerDraft,
  type WebhookTriggerView
} from '@shared/triggers';
import type { OrgTriggerView } from '@shared/redactConfig';
import type { WebhookRevokeReply } from './revokeFlow';

/**
 * TRIGGER IPC — the renderer's side of the trigger config surface.
 *
 * Thin on purpose: `window.cth` already types every call (preload bridges
 * `triggers:*`, `webhooks:*` and `org:*`), so this module exists only for the
 * three things a raw invoke does not do — deep-fill a half-written context rule
 * before it reaches a number input, turn a rejected read into "keep what you
 * have" rather than "adopt nothing", and mint a new endpoint in the same shape
 * Settings → Connections mints one.
 */

/** Shape flows from preload's `webhooks:status` handler, derived rather than
 *  retyped (the WorkersTab convention) so it cannot drift from the real reply. */
export type WebhooksStatus = Awaited<ReturnType<typeof window.cth.webhooksStatus>>;

/* ───────────────────────────── context trigger ───────────────────────────── */

function fillRule(partial: Partial<ContextRule> | undefined, fallback: ContextRule): ContextRule {
  return {
    enabled: partial?.enabled ?? fallback.enabled,
    everyMs: typeof partial?.everyMs === 'number' ? partial.everyMs : fallback.everyMs,
    minContextPct: typeof partial?.minContextPct === 'number' ? partial.minContextPct : fallback.minContextPct,
    minContextPctLargeWindow: typeof partial?.minContextPctLargeWindow === 'number'
      ? partial.minContextPctLargeWindow
      : fallback.minContextPctLargeWindow,
    // t-2025: optional — undefined stays undefined rather than falling back, so "not set"
    // and "fallback happens to have one" cannot be confused.
    minContextTokens: typeof partial?.minContextTokens === 'number' ? partial.minContextTokens : fallback.minContextTokens,
    message: typeof partial?.message === 'string' ? partial.message : fallback.message
  };
}

/**
 * t-774 (Ryan M2): the same read, but able to say it FAILED.
 *
 * `getContextTrigger` below answers the defaults when the call is lost, which is right
 * for a first load — the controls have to show something. It is exactly wrong for
 * reconciling after a failed write: "the defaults" would be indistinguishable from "this
 * is what is stored", and the screen would confidently display a cadence nobody holds.
 * `null` here means only one thing: we could not find out.
 */
export async function reconcileContextTrigger(): Promise<ContextTriggerConfig | null> {
  try {
    const cfg: Partial<ContextTriggerConfig> | null = await window.cth.getContextTrigger();
    if (!cfg) return null;
    return {
      compact: fillRule(cfg.compact, DEFAULT_CONTEXT_TRIGGER.compact),
      clear: fillRule(cfg.clear, DEFAULT_CONTEXT_TRIGGER.clear),
      rotate: fillRule(cfg.rotate, DEFAULT_CONTEXT_TRIGGER.rotate)
    };
  } catch {
    return null;
  }
}

/** Read the context trigger, deep-filled. A half-written sub-object must never
 *  reach the number inputs as `undefined` — React would flip them uncontrolled. */
export async function getContextTrigger(): Promise<ContextTriggerConfig> {
  try {
    const cfg: Partial<ContextTriggerConfig> | null = await window.cth.getContextTrigger();
    return {
      compact: fillRule(cfg?.compact, DEFAULT_CONTEXT_TRIGGER.compact),
      clear: fillRule(cfg?.clear, DEFAULT_CONTEXT_TRIGGER.clear),
      rotate: fillRule(cfg?.rotate, DEFAULT_CONTEXT_TRIGGER.rotate)
    };
  } catch {
    return DEFAULT_CONTEXT_TRIGGER;
  }
}

/**
 * t-774 (4): this was fire-and-forget — the controls had already moved, so a write that
 * never landed left the new cadence on screen while auto-compact went on running the old
 * one, until the next boot. The controls still move first; what changed is that the
 * ANSWER is read. Main replies with the cadence its timers are actually on, so a failure
 * can put the numbers back instead of leaving a setting that exists only on screen.
 *
 * `null` means the call itself was lost, which is a failure, never a success.
 */
export async function setContextTrigger(
  cfg: ContextTriggerConfig
): Promise<{ ok: boolean; error?: string; config: ContextTriggerConfig } | null> {
  try {
    return (await window.cth.setContextTrigger(cfg)) ?? null;
  } catch {
    return null;
  }
}

/* ─────────────────────────────── webhooks ────────────────────────────────── */

/** `null` on failure, never `[]` — a caller would adopt an empty list and wipe
 *  a perfectly good store mirror over one dropped IPC. */
export async function listWebhooks(): Promise<WebhookTriggerView[] | null> {
  try {
    return (await window.cth.listWebhooks()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Persist and hand back main's canonical list — it sanitises what the renderer
 * sends (trims names, refuses an id that is not URL-safe, forces `enabled: false`
 * on a secretless endpoint), so the saved truth can differ from what was sent.
 */
export async function saveWebhooks(list: WebhookTriggerDraft[]): Promise<WebhookTriggerView[] | null> {
  try {
    return (await window.cth.saveWebhooks(list)) ?? null;
  } catch {
    return null;
  }
}

/**
 * t-771: revoking answers whether the endpoint really stopped answering, so the
 * whole reply is handed through. `null` now means only one thing — the call itself
 * was lost — and the caller treats that as a failure, not as "it worked".
 */
export async function deleteWebhook(id: string): Promise<WebhookRevokeReply | null> {
  try {
    return (await window.cth.deleteWebhook(id)) ?? null;
  } catch {
    return null;
  }
}

export async function webhooksStatus(): Promise<WebhooksStatus> {
  try {
    return await window.cth.webhooksStatus();
  } catch {
    return { running: false, endpoints: [] };
  }
}

/** 256 bits of hex, the shape main mints. Only reached if the mint call fails —
 *  a locally minted secret still persists through `saveWebhooks`, so "add
 *  webhook" never silently hands out a blank credential. */
function localSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function generateWebhookSecret(): Promise<string> {
  try {
    const secret = await window.cth.generateWebhookSecret();
    if (secret) return secret;
  } catch { /* fall through to a local mint */ }
  return localSecret();
}

/**
 * A fresh endpoint. Two deliberate choices, both matched to Settings → Connections
 * so an endpoint made in either surface is the same thing:
 *
 *  - the id shape is `wh-<base36 time>-<rand>`. It becomes a public URL path
 *    segment, so it is stable for the endpoint's whole life (never renumbered on
 *    save) and stays inside main's URL-safe charset.
 *  - it arrives DISABLED. The operator copies the URL and the secret, then opts
 *    in — an endpoint that went live the instant it was created would be open
 *    before anyone had been told the address.
 */
export function newWebhook(secret: string, index: number): WebhookTriggerDraft {
  return {
    id: `wh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: index === 0 ? 'inbound' : `inbound ${index + 1}`,
    secret,
    hasSecret: true,
    enabled: false,
    mode: DEFAULT_TRIGGER_MODE,
    schema: DEFAULT_WEBHOOK_SCHEMA,
    createdAt: Date.now()
  };
}

/* ───────────────────────────── organisation ──────────────────────────────── */

/** `null` on failure; the store mirror stands. Presence, never the key — t-827 closed this door,
 *  t-829 made the renderer stop wanting what it used to hand back. */
export async function getOrgTrigger(): Promise<OrgTriggerView | null> {
  try {
    return (await window.cth.getOrgTrigger()) ?? null;
  } catch {
    return null;
  }
}

/** Persist a PATCH. Resolves with the stored state as main reports it — presence, never the key.
 *  `null` on failure, so a caller can tell "main said so" from "main never answered". */
export async function setOrgTrigger(patch: Partial<OrgTriggerConfig>): Promise<OrgTriggerView | null> {
  try {
    return (await window.cth.setOrgTrigger(patch)) ?? null;
  } catch {
    return null;
  }
}
