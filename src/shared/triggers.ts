/**
 * TRIGGERS — every way the God orchestrator gets woken up without a human typing.
 *
 * This module is the single contract shared by main, preload and renderer. Four
 * trigger types live under one roof:
 *
 *   schedules  — recurring dispatched missions (the pre-existing `ScheduledMission`;
 *                still owned by config.missions, surfaced under Triggers)
 *   context    — auto-compaction / auto-clearing of agent terminal context
 *   webhook    — inbound HTTP from arbitrary callers, one entry per endpoint
 *   org        — inbound peer messages from teammates' clone nodes (UI only for now)
 *
 * The webhook and org types both admit an outside party, so both share one
 * `TriggerMode` gate and both write to one `TriggerHistoryEntry` ledger.
 */

/* ────────────────────────────── behaviour gate ───────────────────────────── */

/**
 * How much an external sender is trusted.
 *
 *   strict              — every inbound message waits for the operator's approval.
 *   allow-all           — everything flows straight through: messages, directives
 *                         and communication alike.
 *   communication-only  — informational traffic flows; anything that asks the hive
 *                         to *act* (a directive) waits for approval.
 */
export type TriggerMode = 'strict' | 'allow-all' | 'communication-only';

/** The gate's choices. Label and blurb are i18n keys (`triggerModes.*`, t-590): every
 *  surface shows them through `t`, so webhooks, org and Settings still cannot drift apart. */
export const TRIGGER_MODES: { value: TriggerMode; labelKey: string; blurbKey: string }[] = [
  { value: 'strict', labelKey: 'triggerModes.strict', blurbKey: 'triggerModes.strictBlurb' },
  { value: 'allow-all', labelKey: 'triggerModes.allowAll', blurbKey: 'triggerModes.allowAllBlurb' },
  { value: 'communication-only', labelKey: 'triggerModes.communicationOnly', blurbKey: 'triggerModes.communicationOnlyBlurb' }
];

export const DEFAULT_TRIGGER_MODE: TriggerMode = 'strict';

/**
 * What an inbound message is asking for. A *directive* wants the hive to do work;
 * *communication* is informational (a status question, an FYI, a reply).
 * Senders may declare it; `classifyInboundKind` guesses when they don't.
 */
export type InboundKind = 'directive' | 'communication';

/** Resolve a mode + kind into whether the message may be routed without a human. */
export function isAutoAllowed(mode: TriggerMode, kind: InboundKind): boolean {
  if (mode === 'allow-all') return true;
  if (mode === 'communication-only') return kind === 'communication';
  return false; // strict
}

/**
 * Best-effort guess at intent when the payload doesn't declare `kind`.
 *
 * Deliberately conservative: anything we aren't confident is chatter is treated as
 * a directive, because mis-labelling a directive as communication is what lets
 * unapproved work through in `communication-only` mode. Callers who care should
 * send an explicit `kind`.
 */
export function classifyInboundKind(text: string): InboundKind {
  const t = text.trim().toLowerCase();
  if (!t) return 'communication';
  // A leading question with no imperative reads as someone asking, not tasking.
  const asksOnly = /^(what|how|when|where|who|why|is|are|do|does|did|can|could|status|any)\b/.test(t)
    && t.endsWith('?')
    && !/\b(fix|build|ship|deploy|run|write|create|add|remove|delete|refactor|implement|update|merge|revert)\b/.test(t);
  return asksOnly ? 'communication' : 'directive';
}

/* ──────────────────────────── context trigger ────────────────────────────── */

/**
 * One half of the context trigger (compact, or clear). Both the *message* sent to
 * the agent and the *conditions* that fire it are user-editable — that is the whole
 * point of surfacing this as a trigger rather than leaving it hardcoded.
 *
 * A run fires for an agent when BOTH conditions hold:
 *   - at least `everyMs` has elapsed since the last run, and
 *   - that agent's context is at least `minContextPct` full.
 * `minContextPct` of 0 disables the pressure gate (time alone fires it).
 */
export interface ContextRule {
  enabled: boolean;
  /** Minimum wall-clock gap between runs. */
  everyMs: number;
  /** Percent (0-100) of the context window that must be used before firing. */
  minContextPct: number;
  /**
   * Separate, lower bar for very large context windows (~1M tokens), where a
   * smaller *fraction* is still an enormous absolute amount of text.
   */
  minContextPctLargeWindow: number;
  /**
   * t-2025: an ABSOLUTE token count that fires `compact` regardless of percentage.
   * On a ~1M-token window a session can sit at a third of the window — well under
   * even `minContextPctLargeWindow` — and still re-read hundreds of thousands of
   * tokens from cache on every single turn, forever, because the percentage gate
   * never trips. Measured case (Jim, t-2024/t-2025): 5,162 turns, avg 336k tokens
   * (33% of the window), max 964k — `compact` never fired for most of that session.
   * Unset = behave exactly as before this field existed (percentage only).
   * Checked as EITHER/OR with the percentage bars, not instead of them, and through
   * the SAME idle gate (`canDeliverToAgent`) the percentage trigger already uses —
   * never mid-turn. Only meaningful for `compact` today; `clear`/`rotate` are
   * reached by escalation from `compact`, not by their own absolute bar.
   */
  minContextTokens?: number;
  /**
   * For `compact`: extra focus text appended to the provider's compaction command,
   * on the providers that read trailing text (codex and opencode ignore it, so it
   * is dropped for them rather than typed as stray input).
   *
   * For `clear`: a literal command that OVERRIDES the provider's own clear verb.
   * That override doubles as the escape hatch for providers we deliberately map to
   * nothing — Crush (palette-only), Copilot (print mode), and custom binaries —
   * where the operator knows their CLI and we don't.
   *
   * For `rotate`: unused (rotation is a process stop + fresh respawn, not a typed
   * command) — kept only so `ContextRule`'s shape stays one shape for all three.
   *
   * Empty string = send the provider's bare command.
   */
  message: string;
}

export interface ContextTriggerConfig {
  compact: ContextRule;
  clear: ContextRule;
  /**
   * t-2025: the last rung of the escalation ladder (compact -> clear -> rotate).
   * Ends the agent's Claude Code process and starts a FRESH one (no `--resume`),
   * seeded from its own already-condensed `memory.md` — not reversible in-place
   * like the other two, so it ships disabled by default and, even once enabled,
   * only ever fires for an agent id listed in `HarnessConfig.rotatePilotAgentIds`
   * (unset/empty = nobody, regardless of `rotate.enabled` — see that field's doc,
   * deliberately the OPPOSITE default-permissiveness of e.g. `agentTokenCaps`,
   * because this is new and ends a live process).
   */
  rotate: ContextRule;
}

/**
 * The focus text that has always ridden along with `/compact`. Preserved verbatim
 * as the default so upgrading users see no behaviour change beyond the cadence.
 */
export const DEFAULT_COMPACTION_FOCUS =
  'Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.';

/**
 * Defaults are deliberately TWICE the old cadence and TWICE the previously
 * documented pressure bar.
 *
 * History: `main/config.ts` documented a 30% / 20% context gate that was never
 * actually implemented — every live agent got compacted on every tick, hourly.
 * This makes the gate real and sets it at 2x, so compaction now costs an agent
 * half as many interruptions.
 *
 * Auto-clear ships DISABLED. `/clear` is destructive — it discards context rather
 * than summarising it, and the codebase already gates the manual verb behind a
 * spoken confirm word. Turning it on is an explicit operator choice.
 */
export const DEFAULT_CONTEXT_TRIGGER: ContextTriggerConfig = {
  compact: {
    enabled: true,
    everyMs: 7_200_000, // 2h — was 1h
    minContextPct: 60, // was a documented-but-unenforced 30
    minContextPctLargeWindow: 40, // was a documented-but-unenforced 20
    // t-2025: 200k regardless of window size or percentage — see the field's doc.
    minContextTokens: 200_000,
    message: DEFAULT_COMPACTION_FOCUS
  },
  clear: {
    enabled: false,
    everyMs: 7_200_000,
    minContextPct: 90,
    minContextPctLargeWindow: 80,
    message: ''
  },
  // t-2025: ships disabled, AND still gated behind the (empty-by-default) pilot
  // allowlist even once enabled — see ContextTriggerConfig.rotate's doc.
  rotate: {
    enabled: false,
    everyMs: 7_200_000,
    minContextPct: 90,
    minContextPctLargeWindow: 80,
    message: ''
  }
};

/**
 * t-2025 (angela R1): `passesContextPressure`/`contextFillPct` moved HERE from
 * useHive.ts — they were already pure, but lived in a React hook file whose import
 * graph cannot load under node:test, so the only way to check them was a source-text
 * pin (an `indexOf` on comment wording, blind to the actual comparator). Hoisted so the
 * comparator direction, the exact `minContextTokens` edge, and the EITHER/OR with the
 * percentage bars are all behaviorally testable.
 *
 * Deliberately typed against `ContextReading`, not the renderer's own `Agent` — this
 * module is shared by main/preload/renderer and must not import a renderer-only type.
 */
export interface ContextReading {
  contextTokens?: number;
  contextLimit?: number;
  model?: string;
}

/** At/above this window size an agent counts as "large context" and is judged against
 *  `minContextPctLargeWindow` instead. Sits between the two real-world window sizes the
 *  app ever sees (200k and 1M) so neither lands ambiguously. */
export const LARGE_CONTEXT_WINDOW = 500_000;

/**
 * How full this agent's context window is, 0-100, or null when we have no reading at all.
 *
 * Two sources feed the store and only one is exact: the status-line shim pushes real
 * `contextTokens` + `contextLimit`, while the transcript poll backfills tokens ONLY. So an
 * agent can legitimately know its token count without knowing its window — infer the
 * window the same way the transcript-poll path does rather than throwing the reading away.
 */
export function contextFillPct(a: ContextReading): number | null {
  if (a.contextTokens === undefined || !Number.isFinite(a.contextTokens)) return null;
  const limit = a.contextLimit && a.contextLimit > 0
    ? a.contextLimit
    : (/1m/i.test(a.model ?? '') ? 1_000_000 : 200_000);
  return (a.contextTokens / limit) * 100;
}

/**
 * The context-pressure gate: is this agent full enough to be worth interrupting?
 *
 * `minContextPct` of 0 disables the percentage half (the rule's cadence alone fires it) —
 * that is an explicit operator choice, unaffected by `failClosedOnNoReading` below.
 *
 * FAIL-OPEN when we have no reading, BY DEFAULT. That is the deliberate choice for
 * `compact`/`clear`: context telemetry arrives over the Claude status-line/hook path, so
 * most non-Claude providers report nothing at all. Failing closed there would silently
 * reinstate the very bug this replaces — a fleet that never compacts — only harder to
 * notice. An unmetered agent therefore falls back to time-only firing, which is exactly
 * the old behaviour and no worse.
 *
 * `opts.failClosedOnNoReading` (t-2025, Kelly F1): the opposite is correct for `rotate` —
 * it ends a live process, so "we have no evidence this agent is actually full" must mean
 * "don't rotate it," not "rotate it anyway." Executed proof: with no reading at all,
 * `passesContextPressure({}, DEFAULT_CONTEXT_TRIGGER.rotate)` is `true` (fail-open,
 * unaffected — this is still the right default for the function in general); the caller
 * (`fire()`, useHive.ts) passes `{ failClosedOnNoReading: true }` ONLY for the `rotate`
 * action, which is what actually closes Kelly's gap.
 */
export function passesContextPressure(
  a: ContextReading,
  rule: ContextRule,
  opts?: { failClosedOnNoReading?: boolean }
): boolean {
  // t-2025: an ABSOLUTE token bar fires EITHER/OR with the percentage one — see
  // ContextRule.minContextTokens's doc. This is the fix for the case the percentage
  // gate structurally cannot catch: a ~1M window sitting at a third full, every
  // turn, forever (Jim's measured session, t-2024/t-2025 — avg 336k of ~1M, never
  // crossed the 40% large-window bar). Checked first so it can fire even when the
  // percentage half of the OR would say no.
  if (typeof rule.minContextTokens === 'number' && rule.minContextTokens > 0) {
    const used = a.contextTokens ?? 0;
    if (used >= rule.minContextTokens) return true;
  }
  const large = (a.contextLimit ?? 0) >= LARGE_CONTEXT_WINDOW;
  const bar = large ? rule.minContextPctLargeWindow : rule.minContextPct;
  if (!(bar > 0)) return true;
  const pct = contextFillPct(a);
  if (pct === null) return !opts?.failClosedOnNoReading;
  return pct >= bar;
}

/* ──────────────────────────── webhook triggers ───────────────────────────── */

/**
 * One inbound endpoint. Several may exist at once; they are multiplexed over a
 * single HTTP server + tunnel and told apart by the `id` in the request path, so
 * adding a webhook costs no extra port and no extra tunnel.
 *
 * `secret` is per-endpoint: revoking one caller never disturbs the others.
 */
export interface WebhookTrigger {
  id: string;
  name: string;
  /** Shared secret the caller echoes in `x-md-webhook-secret`. Never logged. */
  secret: string;
  enabled: boolean;
  mode: TriggerMode;
  /** User-editable JSON Schema (serialised) that inbound bodies are checked against. */
  schema: string;
  createdAt: number;
}

/**
 * t-787: what a RENDERER may hold about an endpoint — everything except the secret,
 * plus whether one is stored. `webhooks:list`, `webhooks:save` and `webhooks:delete` all
 * answer in this shape, so which call the UI made cannot change what it learns.
 */
export type WebhookTriggerView = Omit<WebhookTrigger, 'secret'> & { hasSecret: boolean };

/**
 * A row the UI is holding. `secret` is present ONLY for an endpoint this renderer just
 * minted and has not reloaded past — that is the one moment the operator can copy it,
 * which is the whole "shown once, when generated" contract. Everything that comes back
 * from main is a `WebhookTriggerView` and has no secret at all.
 */
export type WebhookTriggerDraft = WebhookTriggerView & { secret?: string };

/**
 * The default contract for an inbound POST. Users may edit this per webhook to
 * match whatever the calling system already emits; `message` is the only field the
 * router truly needs.
 */
export const DEFAULT_WEBHOOK_SCHEMA_OBJECT = {
  type: 'object',
  required: ['message'],
  properties: {
    message: { type: 'string', description: 'What you want the orchestrator to know or do.' },
    title: { type: 'string', description: 'Short label for the kanban card.' },
    kind: {
      type: 'string',
      enum: ['directive', 'communication'],
      description: 'directive = asks the hive to act; communication = informational.'
    },
    from: { type: 'string', description: 'Who is sending, for the trigger history.' }
  }
} as const;

export const DEFAULT_WEBHOOK_SCHEMA = JSON.stringify(DEFAULT_WEBHOOK_SCHEMA_OBJECT, null, 2);

/* ────────────────────────── organisation trigger ─────────────────────────── */

/**
 * Peer-to-peer messaging between teammates' installs. Each teammate runs their own
 * Munder Difflin; setting an org key lets their instance address yours.
 *
 * UI + persistence only for now — the transport service does not exist yet, so
 * nothing reads `apiKey` beyond the settings surfaces that display it.
 */
export interface OrgTriggerConfig {
  apiKey: string;
  enabled: boolean;
  mode: TriggerMode;
}

export const DEFAULT_ORG_TRIGGER: OrgTriggerConfig = {
  apiKey: '',
  enabled: false,
  mode: DEFAULT_TRIGGER_MODE
};

/**
 * The same default as the renderer sees it: presence, never the key (t-829).
 *
 * Spelled out rather than derived, so `redactConfig.ts` keeps importing nothing at runtime — it is
 * loaded standalone by the redaction guards. A test pins the two together
 * (`redactOrgTrigger(DEFAULT_ORG_TRIGGER)` must equal this), so the relationship is MEASURED
 * instead of trusted to whoever edits one of them next.
 */
export const DEFAULT_ORG_TRIGGER_VIEW: { enabled: boolean; mode: TriggerMode; hasApiKey: boolean } = {
  enabled: DEFAULT_ORG_TRIGGER.enabled,
  mode: DEFAULT_ORG_TRIGGER.mode,
  hasApiKey: false
};

/** The copy shown under the org key field is `orgSection.cloneNodeBlurb` (t-590), one key
 *  for both Settings and Triggers so they still agree. */

/* ──────────────────────────── trigger history ────────────────────────────── */

/** t-588s: a Slack row's thread coordinates, plus the LOCAL paths of its downloaded
 *  attachments: exactly what an Approve needs to replay it. No url_private, no token. */
export interface SlackEntryRef {
  channel: string;
  thread_ts: string;
  /** The message's own ts (inbound rows only). */
  ts?: string;
  files?: { path: string; name: string; mimetype: string }[];
}

/**
 * One line in the ledger. Both directions are recorded so the operator can read a
 * conversation as a conversation: what they sent us, and what we said back.
 * `correlationId` ties our outbound reply to the inbound that prompted it.
 */
export interface TriggerHistoryEntry {
  id: string;
  source: 'webhook' | 'org' | 'slack';
  /** Which webhook (or which peer) — `WebhookTrigger.id` for webhooks; the channel id for Slack. */
  sourceId: string;
  /** Display name at the time of the event, so history survives a rename/delete. */
  sourceName: string;
  direction: 'inbound' | 'outbound';
  /** The other party: who sent it to us, or who we sent it to. */
  peer: string;
  title?: string;
  /** Full message body — never truncated at rest; the UI decides how much to show. */
  body: string;
  kind: InboundKind;
  decision?: 'auto-allowed' | 'pending' | 'approved' | 'rejected';
  correlationId?: string;
  taskId?: string;
  at: number;
  /** t-588s: Slack rows only (see SlackEntryRef). */
  slack?: SlackEntryRef;
}

/** Ledger cap, PER SOURCE (t-588s): past it a source's oldest rows are dropped, so the file
 *  can't grow forever and a busy Slack channel can never push a webhook's held row out. */
export const TRIGGER_HISTORY_LIMIT = 500;

/* ───────────────────────── minimal schema validation ─────────────────────── */

/**
 * A deliberately small JSON-Schema subset checker — `type`, `required`,
 * `properties`, `enum`. The project has no validation dependency and inbound
 * webhook bodies do not justify adding one; anything this doesn't understand is
 * ignored rather than treated as a failure, so an exotic user schema degrades to
 * "accept" instead of locking the caller out of their own endpoint.
 */
export function validateAgainstSchema(
  value: unknown,
  schema: unknown
): { ok: true } | { ok: false; error: string } {
  if (!schema || typeof schema !== 'object') return { ok: true };
  const s = schema as Record<string, unknown>;

  const expected = typeof s.type === 'string' ? s.type : undefined;
  if (expected && !matchesType(value, expected)) {
    return { ok: false, error: `expected ${expected}` };
  }

  if (Array.isArray(s.enum) && !s.enum.some((e) => e === value)) {
    return { ok: false, error: `must be one of ${s.enum.map((e) => String(e)).join(', ')}` };
  }

  if (expected === 'object' || (!expected && isPlainObject(value))) {
    if (!isPlainObject(value)) return { ok: false, error: 'expected object' };
    for (const key of Array.isArray(s.required) ? s.required : []) {
      if (typeof key !== 'string') continue;
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined || v === null || v === '') return { ok: false, error: `${key} required` };
    }
    const props = isPlainObject(s.properties) ? s.properties : {};
    for (const [key, sub] of Object.entries(props)) {
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined) continue; // absent optionals are fine; `required` covers the rest
      const r = validateAgainstSchema(v, sub);
      if (!r.ok) return { ok: false, error: `${key}: ${r.error}` };
    }
  }

  return { ok: true };
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return isPlainObject(value);
    case 'null': return value === null;
    default: return true; // unknown type keyword — don't fail the caller over it
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
