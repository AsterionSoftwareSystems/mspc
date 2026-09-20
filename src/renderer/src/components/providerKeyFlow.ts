/**
 * t-771 — clearing a stored provider key is a security action too.
 *
 * `saveKey` has always checked `r.ok` and shown `r.error`; `clearKey` next to it
 * threw the reply away, set `hasKey` to false unconditionally and swallowed the
 * rejection. The two sat ten lines apart, so the screen told the operator the
 * credential was gone whenever the call returned at all — and whenever it did not.
 * The key was still on disk, still usable by anything that reads it.
 *
 * The asymmetry was the bug, so the fix is to make clearing answer the same
 * question saving already answers: did the write land? Extracted here so a reply of
 * `{ ok: false }` and a rejected call can both be driven for real in a test, rather
 * than asserted about in the source.
 */
export interface ProviderKeyReply {
  ok: boolean;
  error?: string;
}

export interface ClearKeyOutcome {
  /** Whether a key is still stored. Only a confirmed clear may turn this off. */
  hasKey: boolean;
  /** Message for the operator. */
  note: string;
  /** True only when the credential is really gone. */
  cleared: boolean;
}

export async function clearProviderKey(
  clear: () => Promise<ProviderKeyReply | undefined>,
  clearedCopy: string,
  failedCopy: string
): Promise<ClearKeyOutcome> {
  try {
    const r = await clear();
    // An undefined reply is not a yes. The bridge answering nothing tells us nothing
    // about the credential, and "nothing" must not read as "gone".
    if (!r || !r.ok) {
      return { hasKey: true, note: (r && r.error) || failedCopy, cleared: false };
    }
    return { hasKey: false, note: clearedCopy, cleared: true };
  } catch (e) {
    // The old catch was a noop, which meant a thrown call left the screen claiming
    // the key had been cleared. A key we could not delete is a key that is still there.
    return { hasKey: true, note: e instanceof Error ? e.message : String(e), cleared: false };
  }
}
