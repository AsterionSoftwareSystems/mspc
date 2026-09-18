/**
 * Focus mode: which agent the full-window terminal is showing, and whether the
 * user wants that view by default.
 *
 * Kept out of the store, and structural rather than typed against `Agent`, so
 * the rules below are testable without dragging zustand into a unit test. Same
 * reasoning as `hooks/queueDelivery.ts`.
 */

/** The subset of an agent these rules need. */
export interface FocusCandidate {
  id: string;
  /** Present once the agent has a terminal. Absent for synthetic agents and for
   *  a persisted agent whose PTY has not been re-established yet. */
  ptyId?: string;
  /** Michael. The restore falls back to him before any other live agent. */
  isGod?: boolean;
}

/**
 * What the stored preference means (t-498). Focus mode is the STANDARD view and
 * the classic floor view is "chill mode": only an explicit '0' — written when the
 * user leaves focus mode — keeps someone in chill mode. A fresh install, or a
 * profile that never toggled (no value at all), opens in focus mode.
 */
export function prefersFocusModeFrom(stored: string | null): boolean {
  return stored !== '0';
}

/**
 * The skin follows the view (t-498, Nicolás): Pro mode — focus mode — wears the
 * Professional skin, Chill mode — the classic floor — wears the Office pixel
 * skin. Keyed on the CHOSEN view (the persisted preference), not on whether the
 * focus overlay happens to be up: at launch the preference is known at once
 * while the overlay waits for a live terminal, and keying on the overlay would
 * flash the other skin in between.
 */
export function skinForView(prefersFocusMode: boolean): 'professional' | 'office' {
  return prefersFocusMode ? 'professional' : 'office';
}

/**
 * t-730: which skin paints the FIRST frame, before `config` has arrived from main.
 *
 * The stored skin wins when there is one. When there is not, the old fallback was
 * a hardcoded 'office', which is the classic floor — so a profile that works in
 * Pro opened in Chill and jumped to Pro seconds later, once a terminal existed
 * and the effect in App.tsx caught the skin up. The view preference is readable
 * SYNCHRONOUSLY at construction (it is one localStorage key), so the first frame
 * can already obey the rule the effect enforces later: the skin follows the view.
 *
 * It needs BOTH values to be absent-safe, and they are not symmetric:
 *
 *   - an explicit skin always wins; this only ever replaces the FALLBACK.
 *   - the view is honoured only when it was explicitly STORED. With no stored
 *     view this returns Office, because the first frame CANNOT TELL a fresh
 *     install from an onboarded profile that never chose: `config` has not
 *     arrived yet, and following `prefersFocusModeFrom(null)` (which is focus
 *     mode) would paint the onboarding wizard professional. App.tsx keeps the
 *     wizard on Office on purpose.
 *
 * SO THIS FUNCTION ALONE DOES NOT STOP THE JUMP, and saying otherwise was the
 * first version's mistake. An onboarded profile with no stored view still
 * painted Office and was moved to Pro an effect later, which is the whole
 * symptom. What closes it is `viewPreferenceToPersist` below: once `config`
 * says onboarding is complete, the de-facto choice is written down, so the NEXT
 * launch has a stored view and this function can honour it at frame one.
 */
export function firstFrameSkin(
  storedSkin: string | null,
  storedFocusMode: string | null
): 'professional' | 'office' {
  if (storedSkin === 'office' || storedSkin === 'professional') return storedSkin;
  if (storedFocusMode === null) return 'office';
  return skinForView(prefersFocusModeFrom(storedFocusMode));
}

/**
 * Keep focus mode pointed at an agent that still exists.
 *
 * Every path that removes an agent already re-homes `selectedId`, but none of
 * them re-homed the focused id, so closing the agent you were focused on left it
 * pointing at nothing. `App.tsx` then finds no agent to render and drops the
 * whole window back to the sidebar, which reads as the app deciding to leave
 * focus mode on your behalf.
 *
 * Closing an agent is not a request to leave focus mode. So follow the selection
 * instead, and only fall out once the last agent is gone.
 *
 * Applies to every removal path, including `reconcileWithLivePtys`: that one runs
 * at STARTUP and prunes agents whose PTY did not survive, so without it a
 * restored focus-mode preference would be undone by the first reconcile.
 */
export function refocusAfterRemoval(
  fullscreenAgentId: string | null,
  agents: FocusCandidate[],
  selectedId: string | null
): string | null {
  if (fullscreenAgentId === null) return null;
  if (agents.some((a) => a.id === fullscreenAgentId)) return fullscreenAgentId;
  return selectedId ?? agents[0]?.id ?? null;
}

/**
 * Resolve a persisted focus-mode preference into an agent to focus on load.
 *
 * The preference is stored as a BOOLEAN, deliberately not as the focused agent's
 * id. An id is meaningless across a restart: that agent may have been closed, or
 * its PTY may not come back, and restoring a stale one lands straight in the
 * dangling reference `refocusAfterRemoval` exists to prevent. The preference
 * means "I work in focus mode", so it resolves against whoever is selected now.
 */
export function focusOnLoad(
  prefersFocusMode: boolean,
  selectedId: string | null
): string | null {
  return prefersFocusMode ? selectedId : null;
}

/**
 * Re-enter focus mode once there is something to focus on.
 *
 * `focusOnLoad` alone was not enough and the reason is a startup ordering one.
 * The store resolves the preference ONCE, while it is being constructed, against
 * the roster read from disk. Every agent in that roster still carries the PTY id
 * it had in the PREVIOUS session, and none of those PTYs exist yet, so the first
 * `reconcileWithLivePtys` correctly prunes the lot and `refocusAfterRemoval`
 * correctly returns null. By the time god respawns with a live terminal the
 * preference has already been read and discarded, so the app opens in the
 * sidebar with `cth.prefersFocusMode` still set to 1.
 *
 * So the preference has to be re-checked whenever the roster changes, not once
 * at construction.
 *
 * Restores only onto an agent that HAS a terminal. `FullscreenTerminal` renders
 * nothing without one and its own re-home effect would immediately bounce us
 * back out, which is a loop rather than a restore.
 *
 * Returns the current value unchanged when there is nothing to do, so callers
 * can compare by identity and skip the state write.
 */
export function restoreFocus(
  prefersFocusMode: boolean,
  fullscreenAgentId: string | null,
  agents: FocusCandidate[],
  selectedId: string | null
): string | null {
  if (!prefersFocusMode) return fullscreenAgentId;
  if (fullscreenAgentId) return fullscreenAgentId;
  // The last focused agent is the selected one — every way into focus mode
  // focuses the agent that is selected, and selectedId is what persists. With no
  // live selection, Michael; then anyone live.
  const selected = agents.find((a) => a.id === selectedId && a.ptyId);
  const god = agents.find((a) => a.isGod && a.ptyId);
  return selected?.id ?? god?.id ?? agents.find((a) => a.ptyId)?.id ?? null;
}

/**
 * t-730: write down the view the user already has, once we can prove they are
 * past onboarding.
 *
 * Pro has been the DEFAULT view since t-498, so "never touched the toggle" and
 * "works in Pro" are the same state — and it is stored as nothing at all. That
 * unwritten default is exactly what the first frame cannot act on, because an
 * empty key also means "fresh install, show the wizard in Office".
 *
 * Making the implicit choice explicit costs one write and removes the ambiguity
 * for good. It records the value that is ALREADY in force (App.tsx's skin effect
 * applies it a frame later either way), so nothing a user sees changes today;
 * what changes is that tomorrow's first frame can read it.
 *
 * Returns null when there is nothing to write — an explicit choice is NEVER
 * overwritten, including an explicit '0'.
 *
 * `onboardingComplete` is a REQUIRED PARAMETER OF THE RULE, not a condition the
 * caller is trusted to check first. The earlier shape put it in an effect's
 * early return, which protected the one call site that existed and nothing else:
 * a second, ungated call added later ran before the wizard's own early return
 * and wrote '1' MID-ONBOARDING, leaving a fresh install in Pro — the exact
 * regression an existing test had already caught once. A guard that depends on
 * every future caller remembering is not a guard. Making it an argument means
 * the compiler asks the next caller the question instead of silently answering
 * it (same reason `nudgeWorker` demands its `provider`).
 *
 * WHAT THAT DOES AND DOES NOT BUY, measured rather than assumed. The parameter
 * is a DECLARATION BY THE CALLER: the compiler asks the question, it does not
 * validate the answer. A caller that passes a literal `true` — say a well-meant
 * "record the view when the wizard finishes" inside OnboardingWizard.tsx, which
 * is the one component running mid-onboarding — compiles clean and writes '1'
 * (measured: it does, and the suite stays green). So this moves the failure from
 * OMISSION, where forgetting is enough, to COMMISSION, where someone has to
 * state something false. It is the same boundary t-723's scope note draws: the
 * rule holds unless a caller lies about the fact it is given.
 *
 * There are THREE ways a caller can get this wrong, not two, and they need
 * different answers:
 *   - OMISSION — forgetting the argument. Closed: the parameter is required, so
 *     it does not compile, and an untyped bypass arrives undefined and returns
 *     null anyway.
 *   - COMMISSION — passing a literal `true` while onboarding is unfinished. NOT
 *     closed, and it cannot be: the compiler asks the question, it does not
 *     validate the answer. Same boundary t-723's scope note draws.
 *   - COERCION — an honest value of the wrong type. This one used to be open in
 *     the worst possible direction: the guard was `!onboardingComplete`, so the
 *     STRING `"false"` — which is truthy — wrote '1'. A caller saying "false"
 *     is DENYING the fact, and the rule read it as consent. That needs no bad
 *     faith at all; it is what comes off an untyped edge such as IPC, an old
 *     JSON, or a setting that used to be a string.
 *
 * Hence `!== true` rather than `!`: ONLY the boolean true writes, so `"false"`,
 * `"no"`, `1`, `{}` and `[]` all land on the safe side. It also makes a
 * paragraph unnecessary, which is the better outcome — the old one explained why
 * a truthy non-boolean was tolerable, and it was wrong to tolerate it.
 *
 * The order still matters and is deliberate: this check runs BEFORE the stored
 * value, so a bypass returns null instead of writing.
 *
 * LIMIT, and it is real: the launch that performs this write has already painted
 * its first frame, so an existing profile still jumps ONE last time, on the
 * first launch after the upgrade. Every launch after that is Pro from frame one.
 *
 * AND THE SAME IS TRUE OF A NEW INSTALL, which is worth saying plainly because
 * the wizard's Office look invites the opposite reading. A fresh profile has no
 * key, so it onboards in Office; completing onboarding writes one; from its
 * SECOND launch it opens Pro at frame one. That is not this function changing
 * what the app defaults to — Pro has been the default view since t-498 and the
 * skin effect already moves such a profile to Pro a frame after Office is
 * painted. What changes is only WHEN it is known, so the first frame stops
 * showing a view the app is about to leave.
 */
export function viewPreferenceToPersist(
  stored: string | null,
  prefersFocusMode: boolean,
  onboardingComplete: boolean
): '0' | '1' | null {
  if (onboardingComplete !== true) return null;
  if (stored !== null) return null;
  return prefersFocusMode ? '1' : '0';
}

