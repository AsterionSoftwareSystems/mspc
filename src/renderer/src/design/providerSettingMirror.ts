/**
 * t-773 phase 3 (pilot) — the `providerBaseUrls` / `providerDefaultModels` mirror.
 *
 * `AiEnginesSettings` saved both on blur like this:
 *
 *     const next = { ...baseUrls, [id]: value.trim() || undefined };
 *     setBaseUrls(next);                                            // adopt on screen FIRST
 *     try { await window.cth.updateConfig({ providerBaseUrls: next }); } catch { }
 *
 * The field takes the new value and the write is swallowed whole, so a refused save leaves a
 * base URL (or a default model) on screen that is not on disk, permanently and silently — and
 * the next agent spawns against the old one. This is case 2 of the card's equivalence standard
 * in its purest remaining form: refused -> return to the PERSISTED value and give a reason.
 *
 * ─── Why this re-reads, same as phase 2 ─────────────────────────────────────────────
 *
 * `config:update` is fail-closed for the write (measured in phase 2: `persistConfig` throws on
 * every failure it knows about and returns only once the bytes are on disk). The failure is a
 * REJECTION, and a rejection carries an `Error`, never the config — so what is actually stored
 * has to be asked for.
 *
 * ─── Three outcomes, and `undefined` is a VALUE here ────────────────────────────────
 *
 *   mirrored  the write landed; `persisted` is what this field now holds.
 *   refused   it did not, AND the re-read told us what is stored. `persisted: undefined` is a
 *             MEASUREMENT — "no override is stored for this provider" — which is a legal and
 *             meaningful value of this field, not an absence of knowledge.
 *   unknown   it did not, and we could not find out. Carries NO `persisted` key at all.
 *
 * That last distinction is the one Kelly's M12 caught in phase 2 when it was pinned on only one
 * of the two paths that produce it. Here BOTH unknown paths are pinned from the start.
 *
 * NOT generalised with `terminalThemeMirror` yet, deliberately: two uses is not a shape. When a
 * third site needs it, the common core is worth extracting; doing it at n=2 would fix the
 * abstraction to whatever these two happen to share.
 */

export type ProviderMap = Record<string, string | undefined>;

/**
 * Every entry of a provider map, normalised the way a save normalises its own field.
 *
 * t-820 (Kelly's N3, t-773 phase-3 gate): this lived inside `AiEnginesSettings` as a closure, and
 * the only thing pinning it was a source assertion counting `...normalised(` — which measures
 * SPELLING, not behaviour. Kelly removed the `.trim()` and the whole suite stayed green; measured
 * again here before touching anything: 101/101 across every suite that reads that file. A decision
 * a mutation test cannot reach is a decision nothing is defending, which is the reason this card's
 * pilot moved decisions out of the component in the first place — this one was simply missed.
 *
 * Whitespace-only collapses to `undefined`, not `''`: the map's absent-entry spelling is
 * `undefined` (`persistedIn` reads a missing key as "no override stored"), so a field the operator
 * blanked and a field they filled with spaces have to arrive at the same answer. Storing `''`
 * would invent a third state that every reader would then have to know about.
 */
export function normalised(m: Partial<Record<string, string>>): ProviderMap {
  const out: ProviderMap = {};
  for (const [k, v] of Object.entries(m)) out[k] = v?.trim() || undefined;
  return out;
}

export type FieldMirrorOutcome =
  | { state: 'mirrored'; persisted: string | undefined }
  | { state: 'refused'; persisted: string | undefined; cause: string }
  | { state: 'unknown'; cause: string };

export interface FieldMirrorDeps {
  /** `window.cth.updateConfig`, already bound to the right config key. */
  write: (next: ProviderMap) => unknown;
  /** `window.cth.getConfig`. Asked ONLY after a refusal. */
  read: () => unknown;
  /** The config key holding the map — 'providerBaseUrls' or 'providerDefaultModels'. */
  configKey: string;
  /** Which provider's entry this field is. */
  field: string;
}

function causeOf(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const s = typeof e === 'string' ? e : String(e ?? '');
  return s === '' || s === 'undefined' || s === 'null' ? 'unknown' : s;
}

/** `{ known: false }` means we could not find out — never "nothing is stored", which is
 *  `{ known: true, value: undefined }` and is a different thing to tell someone. */
function persistedIn(cfg: unknown, configKey: string, field: string):
  { known: true; value: string | undefined } | { known: false } {
  if (!cfg || typeof cfg !== 'object') return { known: false };
  const map = (cfg as Record<string, unknown>)[configKey];
  // The key being absent is a readable config that simply stores no overrides: measured.
  if (map === undefined || map === null) return { known: true, value: undefined };
  if (typeof map !== 'object') return { known: false };
  const v = (map as Record<string, unknown>)[field];
  if (v === undefined || v === null) return { known: true, value: undefined };
  return typeof v === 'string' ? { known: true, value: v } : { known: false };
}

export async function mirrorProviderSetting(
  next: ProviderMap,
  deps: FieldMirrorDeps
): Promise<FieldMirrorOutcome> {
  let cause: string;
  try {
    await deps.write(next);
    return { state: 'mirrored', persisted: next[deps.field] };
  } catch (e) {
    cause = causeOf(e);
  }
  try {
    const found = persistedIn(await deps.read(), deps.configKey, deps.field);
    if (!found.known) return { state: 'unknown', cause };
    return { state: 'refused', persisted: found.value, cause };
  } catch {
    return { state: 'unknown', cause };
  }
}

/**
 * What the field should show after an outcome — or nothing at all.
 *
 * t-820 S3 (Kelly, re-measuring my own t-820 fix): the apply decision lived in the component as
 * `if (outcome.state === 'unknown') return; apply(outcome.persisted);`, and the only thing holding
 * it was a regex looking for that spelling. She inserted `if (outcome.state == 'mirrored') return;`
 * ABOVE it — the shipped bug, restored — and 111/111 stayed green, because the regex still found
 * the line it was looking for further down. **That is exactly my own N3 diagnosis turned on my own
 * fix**: a decision left in a component is reachable only by spelling, and spelling survives a line
 * inserted above it.
 *
 * So the decision moves here, where a test can execute it.
 *
 * THE RETURN IS A BOX, not a bare value, and that is the whole point. `refused` with
 * `persisted: undefined` is a MEASURED absence — "nothing is stored, the built-in default
 * applies" — and it must be applied. `unknown` is "we could not find out" and must apply nothing.
 * A bare `string | undefined` would spell those two identically and force the caller to ask the
 * state again, which is the coupling this function exists to remove. `{ value }` vs `undefined`
 * keeps the card's founding invariant: an unknown must not share a representation with a measured
 * value.
 */
export function valueToApply(outcome: FieldMirrorOutcome): { value: string | undefined } | undefined {
  // Read off the SHAPE, not the state name: an outcome that carries a `persisted` field carries a
  // measurement, and `unknown` has no such field. A fourth state gets this right by construction.
  return 'persisted' in outcome ? { value: outcome.persisted } : undefined;
}

/** The copy key for an outcome, or `undefined` when there is nothing to say. Flat keys rather
 *  than one sentence with the value interpolated: the value is a URL or a model id, and
 *  dropping it mid-sentence is the t-437 hazard. */
export function fieldNoticeKey(outcome: FieldMirrorOutcome): string | undefined {
  if (outcome.state === 'mirrored') return undefined;
  if (outcome.state === 'unknown') return 'aiEngines.mirror.unknown';
  return outcome.persisted === undefined
    ? 'aiEngines.mirror.refusedNone'
    : 'aiEngines.mirror.refused';
}

/**
 * What the field's warning should say AFTER this outcome, given what it says now.
 *
 * R1 (Angela, phase-3 first-pass) was a note with one writer and no eraser: a refusal set
 * "Not saved", a later successful save returned early, and the warning stayed beside a value
 * that was now on disk until the view unmounted. The same class of lie this card removes, only
 * pointing the other way.
 *
 * It is a FUNCTION, not two `setState` calls in a component, so the sequence that produced the
 * bug — refused THEN mirrored — can be tested as a sequence and mutated by name. The first pin
 * for this was a source regex, which is the weaker thing god asked to replace.
 */
export function noteAfter(outcome: FieldMirrorOutcome, current: string | undefined,
                          say: (key: string, cause: string) => string): string | undefined {
  // It landed: whatever the warning said is now false, so it goes — whether or not one was there.
  if (outcome.state === 'mirrored') return undefined;
  const key = fieldNoticeKey(outcome);
  return key ? say(key, outcome.cause) : current;
}
