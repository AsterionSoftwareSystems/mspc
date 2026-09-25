import { type OrgTriggerConfig } from '@shared/triggers';

/**
 * t-825 — WHAT `config:get` SENDS IS NOT WHAT THE STORE PROMISES, AND A CAST SAID IT WAS.
 *
 * t-787 put `redactConfig` on `config:get`, and it strips `orgTrigger.apiKey`, replacing it with
 * `hasApiKey`. `RedactedHarnessConfig` says so precisely:
 *
 *     orgTrigger?: Omit<NonNullable<HarnessConfig['orgTrigger']>, 'apiKey'> & { hasApiKey: boolean }
 *
 * The type was RIGHT. `App.tsx` then wrote `const withTriggers = c as HarnessConfig` — a cast
 * asserting the UNREDACTED shape over a payload that had just been redacted — and handed
 * `withTriggers.orgTrigger` straight to a store field typed `OrgTriggerConfig`, whose `apiKey` is
 * `string`. From there `triggerHistoryVisible` read `s.orgTrigger.apiKey.trim()`, three renderers
 * called it during first paint, and 0.4.655 died at boot:
 *
 *     Uncaught TypeError: Cannot read properties of undefined (reading 'trim')
 *
 * The renderer never reached `renderer-ready` usefully, so the team restore never ran, no agent
 * came back, and the updater rolled the machine back to 0.4.654.
 *
 * THE `??` LOOKED LIKE THE GUARD AND WAS NOT. `withTriggers.orgTrigger ?? DEFAULT_ORG_TRIGGER`
 * defends against an ABSENT field. The field was PRESENT — and the wrong shape. That is why the
 * updater's smoke-open passed and the real machine did not: the smoke seeds a config with no
 * `orgTrigger` at all, so the default fired and `apiKey` was `''`. Every real config has one.
 * A guard that only answers "is it there?" cannot see a payload that is there and lying.
 *
 * SO THE FIX IS A BOUNDARY, NOT A `?.`. Adding `?.` at the selector would have made that one line
 * survive and left the next reader of `apiKey` to find the same hole — `OrgSection` and
 * `AutomationsScreen` both call `.trim()` on it too. The store field is a MIRROR of a remote
 * shape, so the place to make it true is where the remote shape arrives.
 *
 * WHY AN ABSENT `apiKey` KEEPS THE CURRENT ONE INSTEAD OF BLANKING IT. A payload that omits the
 * key is not telling us the key is empty — it is not telling us the key at all. `hasApiKey` is
 * the measurement of presence; the missing `apiKey` is silence. Blanking on silence would wipe
 * the value the operator is typing: `applyOrg` writes the key to the store AND to config, the
 * write fires `config:changed`, and that echo comes back redacted. The operator would watch the
 * field they just filled empty itself. (`org:getTrigger` still answers with a real `apiKey`, and
 * that door is honoured here — when a value IS carried, it wins.)
 *
 * KNOWN GAP, DECLARED RATHER THAN QUIETLY SHIPPED: after a fresh load the two masked surfaces
 * bind `value={orgTrigger.apiKey}`, which is now `''` even when a key IS stored on disk, so an
 * existing key reads as "none set". That is inherent to t-787 (the key genuinely no longer
 * crosses), not introduced here, and `hasApiKey` is the fact those surfaces would need. Wiring it
 * through is a separate change and is NOT made here.
 */

/** The shape `config:get` actually delivers: presence, never the value. */
export type RedactedOrgTrigger = Omit<OrgTriggerConfig, 'apiKey'> & { hasApiKey: boolean };

/**
 * Make a store-shaped `orgTrigger` out of whatever a door delivered.
 *
 * The returned object ALWAYS has a string `apiKey` — that is the structural promise every reader
 * of this field already assumed and nothing enforced.
 */
export function mirrorOrgTrigger(
  incoming: OrgTriggerConfig | RedactedOrgTrigger,
  current: OrgTriggerConfig
): OrgTriggerConfig {
  // Read through `unknown`: the caller's type is a claim about a payload that crossed IPC, and
  // this module exists because such a claim was already wrong once.
  const carried = (incoming as { apiKey?: unknown }).apiKey;
  // `hasApiKey` is dropped rather than spread through: it is the REDACTED vocabulary, and letting
  // it ride along inside a value typed `OrgTriggerConfig` would put the object one step out of
  // step with its own type again — the exact defect this module exists to end. Any OTHER field is
  // kept, so a future addition to `OrgTriggerConfig` does not silently vanish here.
  const { hasApiKey: _presenceMarker, ...rest } = incoming as RedactedOrgTrigger;
  void _presenceMarker;
  return {
    ...(rest as Omit<OrgTriggerConfig, 'apiKey'>),
    apiKey: typeof carried === 'string' ? carried : current.apiKey
  };
}
