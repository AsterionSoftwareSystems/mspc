/** Slash commands that open an interactive picker/panel instead of starting a
 * normal agent turn. Automated queue delivery must wait until that UI closes. */
const INTERACTIVE_COMMANDS = new Set([
  '/model',
  '/reasoning',
  '/permissions',
  '/permission',
  '/provider',
  '/settings',
  '/config',
  '/experimental',
  '/experiments',
  '/hooks',
  '/mcp',
  '/apps',
  '/plugins',
  '/resume',
  '/sessions'
]);

export function opensInteractiveTerminalUi(input: string): boolean {
  // Only a BARE command opens a picker. `/model` prompts you to choose;
  // `/model sonnet` applies the argument and returns to the prompt with no UI
  // to close. Matching on the first token alone latched the block on the second
  // form too, and nothing could ever clear it — the agent's message queue then
  // silently stopped delivering for the rest of the session.
  const trimmed = input.trim().toLowerCase();
  if (/\s/.test(trimmed)) return false;
  return INTERACTIVE_COMMANDS.has(trimmed);
}

/** t-2078 (Jim's re-check, P2): xterm's own automatic reply to the running program, sent
 *  through the SAME onData channel as a genuine keystroke -- a focus report (DECSET 1004:
 *  `\x1b[I`/`\x1b[O` on every window focus change), a cursor-position report (`\x1b[<row>;<col>R`)
 *  or a device-attributes reply (`\x1b[?...c` / `\x1b[>...c`), whichever the program queried
 *  for. None of these are the user doing anything, so none should read as "the user has the
 *  prompt now." */
export function isTerminalAutoReply(data: string): boolean {
  return /^\x1b\[(?:[IO]|\d*;\d*R|[?>]?[\d;]*c)$/.test(data);
}

/** Follow output only if the user was already at (or one line from) the bottom.
 * This keeps live TUIs visible without yanking someone reading scrollback. */
export function shouldFollowTerminalOutput(viewportY: number, baseY: number): boolean {
  return baseY - viewportY <= 1;
}

/** How long an untouched draft on the prompt keeps blocking queue delivery.
 *
 * The block exists so automation can't fuse its text onto a half-written line.
 * It still has to expire, because the flag is set from KEYSTROKES and a TUI that
 * swallows keys for its own UI can leave it set while the prompt is visibly
 * empty — a phantom draft, which wedged the queue for the rest of the session.
 *
 * Half an hour, not a minute. The old 60s window fired while the user had merely
 * paused to think, and treating a real draft as abandoned is the expensive
 * mistake; leaving a queued message parked a while longer is the cheap one. When
 * it does fire, delivery simply types after the existing text (the two fuse into
 * one prompt) — automation never deletes what the user wrote. */
export const STALE_INPUT_MS = 1_800_000;

/** How long an untouched picker keeps blocking queue delivery.
 * The picker latch is set when the user submits a bare `/model`-style command
 * and is cleared by an Enter, Escape or Ctrl-C typed into that terminal — so a
 * picker closed any other way leaves it set with no path back. Same half hour,
 * same reason: it is the user's menu, so wait a long time, then deliver. We
 * never send Escape ourselves; closing someone's open menu to make room for a
 * queued message is not ours to do. */
export const STALE_PICKER_MS = 1_800_000;

export interface TerminalAutomationState {
  exited: boolean;
  pickerOpen: boolean;
  inputDirty: boolean;
  settleUntil: number;
  inputDirtyAt?: number; // last keystroke that left a draft; absent ⇒ never expires
  pickerOpenedAt?: number; // when the picker latched; absent ⇒ never expires
  /** t-591b: automation typed a message whose Enter did not submit, so its text is
   *  still on the prompt. It holds delivery like a user draft, but it does NOT expire:
   *  typing after it is exactly the pile-up. A submit hook, the user's own keystroke,
   *  clearing the draft or a respawn releases it. */
  automationDraft?: boolean;
  /** t-2021: an Enter-only retry (retryUnsubmittedEnter) is in progress for this
   *  draft. Checked SEPARATELY from `automationDraft`: a hook event unrelated to our stuck
   *  nudge (the agent doing something else entirely) clears `automationDraft` unconditionally
   *  the moment it arrives (useHive's SUBMIT_EVIDENCE_EVENTS listener) — which, mid-retry,
   *  would let automation own the prompt again and type a second message onto text that never
   *  actually left it. This flag survives that: only the retry's own completion clears it. */
  retryingUnsubmitted?: boolean;
}

/** A picker nobody has interacted with for STALE_PICKER_MS is treated as gone. */
export function isStaleTerminalPicker(
  state: TerminalAutomationState,
  now = Date.now()
): boolean {
  return state.pickerOpen
    && state.pickerOpenedAt !== undefined
    && now - state.pickerOpenedAt >= STALE_PICKER_MS;
}

/** Why automation may not own the prompt right now, or null when it may. */
export type TerminalAutomationBlock = 'exited' | 'picker' | 'draft' | 'settling' | null;

/** A draft nobody has touched for STALE_INPUT_MS is treated as abandoned. */
export function isStaleTerminalDraft(
  state: TerminalAutomationState,
  now = Date.now()
): boolean {
  return state.inputDirty
    && state.inputDirtyAt !== undefined
    && now - state.inputDirtyAt >= STALE_INPUT_MS;
}

export function terminalAutomationBlock(
  state: TerminalAutomationState,
  now = Date.now()
): TerminalAutomationBlock {
  if (state.exited) return 'exited';
  if (state.pickerOpen && !isStaleTerminalPicker(state, now)) return 'picker';
  if (state.retryingUnsubmitted) return 'draft';
  if (state.inputDirty && !isStaleTerminalDraft(state, now)) return 'draft';
  if (state.automationDraft) return 'draft';
  if (now < state.settleUntil) return 'settling';
  return null;
}

/** Automatic writes may own the prompt only when no user draft or picker does. */
export function canAutomateTerminal(
  state: TerminalAutomationState,
  now = Date.now()
): boolean {
  return terminalAutomationBlock(state, now) === null;
}

/** A horizontal rule row: Claude Code draws its input box between two of them. */
const RULE_ROW = /^[\s─━═╭╮╰╯]*[─━═]{8,}[\s─━═╭╮╰╯]*$/;

/** t-591b: the text in Claude Code's input box around the cursor. The box sits between
 *  two rule rows, and a long prompt WRAPS across several rows with the cursor on the last
 *  one (the fork's pile-up: `❯ /remote-control MichaelYou have new hive inbox…` over three
 *  rows), so the cursor row alone cannot say what the prompt holds. `rows` is the screen
 *  as plain text and `cursorRow` the cursor's index in it. Returns the box's text with the
 *  prompt marker dropped and whitespace squashed, or null when no box encloses the cursor
 *  (then the screen is not evidence of anything). */
export function promptBlockFromRows(rows: readonly string[], cursorRow: number): string | null {
  if (cursorRow < 0 || cursorRow >= rows.length) return null;
  let top = -1;
  for (let i = cursorRow; i >= 0 && cursorRow - i <= 20; i--) {
    if (RULE_ROW.test(rows[i])) { top = i; break; }
  }
  let bottom = -1;
  for (let i = cursorRow + 1; i < rows.length && i - cursorRow <= 8; i++) {
    if (RULE_ROW.test(rows[i])) { bottom = i; break; }
  }
  if (top < 0 || bottom < 0) return null;
  return rows.slice(top + 1, bottom)
    .map((r) => r.replace(/^[\s│|]*[❯>]?\s?/, '').replace(/[\s│|]+$/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** t-591b: a text automation typed that is not (yet) known to be submitted. */
export interface AutomationPending { tail: string; at: number }

/** How long a pending automation text holds delivery when the screen cannot be read. */
export const PENDING_UNREADABLE_MS = 30_000;

const squashSpace = (s: string): string => s.replace(/\s+/g, '');

/** What the input box is checked for: the typed text's last 16 characters, ignoring
 *  whitespace (a wrapped prompt breaks its lines anywhere). */
export function pendingTail(text: string): string {
  return squashSpace(text).slice(-16);
}

/** Is automation's own pending text still in the input box? A POSITIVE match on its
 *  tail. An empty prompt shows a placeholder (`Try "refactor <filepath>"`), which never
 *  matches, so it never holds delivery; asking "is the prompt empty?" instead would
 *  read that placeholder as text and hold everything. An unreadable screen holds the
 *  text only for PENDING_UNREADABLE_MS. */
export function pendingStillOnPrompt(p: AutomationPending, block: string | null, now: number): boolean {
  if (!p.tail) return false;
  if (block === null) return now - p.at < PENDING_UNREADABLE_MS;
  return squashSpace(block).includes(p.tail);
}
