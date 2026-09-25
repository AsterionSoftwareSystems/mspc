/**
 * t-787 — the config the renderer is allowed to hold.
 *
 * `config:get` returned `readConfig()` whole, and the `config:changed` broadcast pushed the same
 * object to every window. That is the entire `HarnessConfig`, secrets included: the Slack signing
 * secret and bot token, the webhook secrets, the org API key. The product already states the
 * opposite rule in two places — `realtime.ts` ("the key is never returned over IPC, never logged")
 * and the preload's `IntegrationRecordView` ("a secret value is NEVER returned over IPC") — and
 * `integrations.listRecordsRedacted()` already implements it for one surface. This closes the gap
 * for the rest, in the same shape, rather than inventing a second convention.
 *
 * WHAT COUNTS AS A SECRET HERE, measured rather than remembered. My own card text named three
 * fields; reading the type found six, and Jim's review found a seventh:
 *   - `slackSigningSecret`, `slackBotToken`   — Slack app credentials
 *   - `groqApiKey`                             — the Free Flow dictation key. Its own declaration
 *     in `main/config.ts` and the "six secret families" comment in `shared/floorPackage.ts` BOTH
 *     already called it a secret that never crosses IPC; only this list disagreed, which is why
 *     `App.tsx` could read the raw value off a config push.
 *   - `webhookSecret`                          — the global webhook shared secret
 *   - `webhookTriggers[].secret`               — one per endpoint, so revoking one is not all
 *   - `orgTrigger.apiKey`                      — addresses this install from a teammate's
 *   - `integrations[].secretRef`               — the broker HANDLE. Not the secret value, but the
 *     preload's own `IntegrationRecordView` already omits it, so shipping it through a different
 *     channel would make the redaction depend on which door the renderer knocked at.
 *
 * KEYS ARE OMITTED, NOT SET TO `undefined`, AND THAT IS LOAD-BEARING. `writeConfig` merges with
 * `{...current, ...patch}`, so a key PRESENT with value `undefined` overwrites the stored secret,
 * while an ABSENT key leaves it alone. A renderer that reads its config and later writes it back —
 * which is exactly what the Settings surfaces do — would therefore erase every secret in the file
 * if this redaction merely blanked them. Omission makes the round trip safe by construction
 * instead of by everyone remembering.
 */
import type { HarnessConfig } from '../main/config';
import type { WebhookTrigger, WebhookTriggerView } from './triggers';

/** The secret-bearing top-level keys, named once so the type and the function cannot drift. */
export const REDACTED_CONFIG_KEYS = ['slackSigningSecret', 'slackBotToken', 'webhookSecret', 'groqApiKey'] as const;

/** The renderer-safe shape of the organisation trigger: the key replaced by its presence.
 *  Named (rather than spelled inline) so every door can state the shape it answers in. */
export type OrgTriggerView = Omit<NonNullable<HarnessConfig['orgTrigger']>, 'apiKey'> & { hasApiKey: boolean };

export type RedactedHarnessConfig =
  Omit<HarnessConfig, typeof REDACTED_CONFIG_KEYS[number] | 'orgTrigger' | 'webhookTriggers' | 'integrations'> & {
    /** Presence, never the value — the same `has*` shape `IntegrationRecordView` uses. */
    hasSlackSigningSecret: boolean;
    hasSlackBotToken: boolean;
    hasWebhookSecret: boolean;
    hasGroqApiKey: boolean;
    orgTrigger?: OrgTriggerView;
    webhookTriggers?: WebhookTriggerView[];
    integrations?: Array<Omit<NonNullable<HarnessConfig['integrations']>[number], 'secretRef'> & { hasSecret: boolean }>;
  };

const present = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;

/**
 * t-821 — A FIELD TYPED AS AN ARRAY IS NOT ONE ON DISK, AND THIS FUNCTION MUST NOT BE THE PLACE
 * THAT FINDS OUT. `config.json` is a file: a hand edit, an older writer, or a harness that seeds a
 * fixture can put an object where `HarnessConfig` promises `IntegrationRecord[]`, and the type
 * says nothing at runtime. `redactConfig` sits on `config:get`, which the renderer awaits before
 * it can paint, so a `TypeError` here is not a bad field — it is an app that never reaches
 * `renderer-ready`. That is a catastrophic failure mode for a cosmetic input problem.
 *
 * Coerce, do not validate: a non-array is treated as empty rather than rejected, because the job
 * of this module is to make a config SAFE to hand to a renderer, not to police the file. Whoever
 * wrote the wrong shape still has it on disk; nothing here rewrites it.
 */
const asArray = <T>(value: unknown): readonly T[] => (Array.isArray(value) ? (value as T[]) : []);

/**
 * t-821 R2 (Angela's review): COERCING THE CONTAINER LEFT THE ELEMENTS UNCOVERED. `asArray` fixed
 * `integrations: {}`, and `integrations: [null]` went straight on throwing — the destructuring
 * `({ secretRef, ...record })` cannot take `null`, so the crash and its blast radius were exactly
 * the same one field deeper. That is the t-787 mistake repeated: patch the shape the report named
 * and leave the class alive one level down. `[42, 'junk']` never threw; only `null`/`undefined`
 * elements do, which is precisely why eyeballing the array "looking fine" proves nothing.
 *
 * Non-objects are DROPPED rather than mapped to empty records: an entry that is not an object is
 * not a redactable record, and inventing a `{hasSecret:false}` row for it would put a phantom
 * integration in front of the operator. A shorter list is honest; a fabricated row is not.
 */
const asRecords = <T>(value: unknown): T[] =>
  asArray<unknown>(value).filter((entry): entry is T => !!entry && typeof entry === 'object');

/**
 * Strip every secret from a config before it crosses to a renderer.
 *
 * Deliberately total and boring: it never throws, never consults state, and never depends on
 * which handler called it, so the same object shape leaves through `config:get` and through the
 * `config:changed` broadcast. Those two drifting apart is how a redaction survives review and
 * still leaks — one door fixed, the other forgotten.
 */
export function redactConfig(config: HarnessConfig): RedactedHarnessConfig {
  const { orgTrigger, webhookTriggers, integrations, ...rest } =
    config as HarnessConfig & Record<string, unknown>;

  // R2: THE LIST IS LOAD-BEARING, and it was not. The top-level keys were destructured by hand
  // beside it, so the constant only DOCUMENTED the set — removing `groqApiKey` from it left the
  // redaction working and every test green, which is the exact mutant Jim asked for. Walking the
  // list instead makes a key dropped from it a key that leaks, so the guard tests can see it.
  const plain = rest as Record<string, unknown>;
  const secretKeys = REDACTED_CONFIG_KEYS as readonly string[];
  const redacted = {} as Record<string, unknown>;
  for (const [key, value] of Object.entries(plain)) if (!secretKeys.includes(key)) redacted[key] = value;
  // `slackBotToken` → `hasSlackBotToken`, the same spelling the mirrors and the guard derive.
  for (const key of secretKeys) redacted[`has${key[0].toUpperCase()}${key.slice(1)}`] = present(config[key as keyof HarnessConfig]);

  // A truthy NON-OBJECT does not throw here, it spreads into junk — a string becomes {0:'a',...}
  // and `hasApiKey:false`, a shape no consumer expects. Absent is the honest answer.
  if (orgTrigger && typeof orgTrigger === 'object') redacted.orgTrigger = redactOrgTrigger(orgTrigger);
  if (webhookTriggers) redacted.webhookTriggers = redactWebhookTriggers(webhookTriggers);
  // The truthiness test is KEPT, so an absent field stays absent — omission is the round-trip
  // rule this module is built on. `asArray` only changes what happens when the field is PRESENT
  // and the wrong shape, which is the crash: `{}` is truthy, and `{}.map` is not a function.
  if (integrations) {
    redacted.integrations = asRecords<NonNullable<HarnessConfig['integrations']>[number]>(integrations)
      .map(({ secretRef, ...record }) => ({ ...record, hasSecret: present(secretRef) }));
  }
  return redacted as unknown as RedactedHarnessConfig;
}

/**
 * The organisation trigger a renderer may hold.
 *
 * t-827: THIS PROJECTION WAS INLINE IN `redactConfig`, AND THAT IS PRECISELY WHY `org:getTrigger`
 * LEAKED. `redactWebhookTriggers` below was extracted for exactly this reason in t-787 R2c — its
 * siblings reach it directly — but `orgTrigger`'s projection stayed a few lines inside the only
 * function that performed it, so the two `org:*` handlers had nowhere to go and answered with the
 * raw config section, `apiKey` and all. A redaction that exists only inside one caller is a
 * redaction the next door cannot use, and the next door is always written by someone who did not
 * read this file.
 *
 * Both `org:getTrigger` (read) and `org:setTrigger` (which answered with the object it had just
 * persisted) now come through here, so the family answers in ONE shape. That is the same defect
 * t-787 R2c found in the webhook family, one file over: the read door redacted, the write sibling
 * forgotten.
 */
export function redactOrgTrigger(trigger: NonNullable<HarnessConfig['orgTrigger']>): OrgTriggerView {
  const { apiKey, ...org } = trigger;
  return { ...org, hasApiKey: present(apiKey) };
}

/**
 * The endpoint list a renderer may hold.
 *
 * R2c: `webhooks:list` was redacted and its two siblings were not. `webhooks:save` returns the
 * sanitised list — WITH the secrets it filled in from disk for every field the renderer did not
 * send — and `webhooks:delete` answers with `readTriggers()`. So renaming an endpoint, or
 * revoking one, handed back every other endpoint's secret: the same one-door-fixed-one-forgotten
 * shape as config:get versus config:update, one file over. All three now answer through here.
 */
export function redactWebhookTriggers(list: readonly WebhookTrigger[]): WebhookTriggerView[] {
  // Hardened for the same reason: `webhooks:save`/`webhooks:delete` reach this directly, so it is
  // its own door, not merely a helper of `redactConfig`.
  return asRecords<WebhookTrigger>(list).map(({ secret, ...trigger }) => ({ ...trigger, hasSecret: present(secret) }));
}

/**
 * Has a redaction let something through? Used by the guard test, and cheap enough to be worth
 * keeping as a runtime assertion if anyone ever wants one.
 *
 * It walks the WHOLE object rather than checking the known keys, because the failure this card is
 * about is a field nobody remembered to add to a list. A new secret in `HarnessConfig` should make
 * this fail on the day it is added, not on the day someone reads the diff.
 */
export function findSecretLeak(value: unknown, secrets: readonly string[]): string | null {
  const wanted = secrets.filter((s) => typeof s === 'string' && s.length > 0);
  if (!wanted.length) return null;
  const seen = new Set<unknown>();
  const walk = (node: unknown, path: string): string | null => {
    if (typeof node === 'string') return wanted.some((s) => node.includes(s)) ? path : null;
    if (!node || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const hit = walk(child, path ? `${path}.${key}` : key);
      if (hit) return hit;
    }
    return null;
  };
  return walk(value, '');
}
