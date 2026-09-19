/**
 * t-591b: type an automated message into an agent's TUI and make sure it was SUBMITTED.
 *
 * Both automated writers (the renderer queue's submitToPty and the main-process
 * watchdog's nudgeWorker) used to write the text, sleep 140 ms, write "\r" and
 * call it delivered. A delay between two write()s does not guarantee a gap between
 * the TUI's read()s: when both chunks are read together the "\r" becomes a newline
 * INSIDE the input box, the notice sits there unsent, the queue acknowledges it,
 * and the next nudge is typed on top of it (research/munder-difflin/t591-inject-
 * submit-dwight.md). This module is the one place both writers now go through, so
 * the two paths cannot drift, as with pastePayloadFor.
 *
 * Evidence of a submit is a hook, not the screen. For Claude every real submit
 * fires UserPromptSubmit, which main sees through the HookServer and the renderer
 * as a hook event. The screen is not evidence: in the failure the cursor sits on
 * the EMPTY line below the stuck text (the incident screenshot), so a prompt-line
 * read reports "empty" exactly when the text is still there; and pty output only
 * proves the TUI redrew, which a newline inside the input box also does.
 */
import type { AgentProvider } from './agentProvider';
import { configErrorBlocker } from './claudeConfigGuard';

export interface PtyWriteResult { ok: boolean; error?: string }

export interface SubmitIO {
  write(data: string): PtyWriteResult | Promise<PtyWriteResult>;
  sleep(ms: number): Promise<void>;
  /** Evidence the prompt was accepted since the Enter. Omit it to skip
   *  verification (the texts and providers we do not verify keep the old path). */
  submitted?: () => boolean | Promise<boolean>;
  /** The screen as plain text (see screenText), read BEFORE the text and before every
   *  Enter so a dialog is never typed into or answered. Omitted = no check. */
  screen?: () => string | Promise<string>;
  /** The blockers to apply; SUBMIT_BLOCKERS when omitted. */
  blockers?: readonly SubmitBlocker[];
  /** The text in the input box right now (renderer: terminalPromptBlock), or null when
   *  the screen is not evidence. Used for the slash checks below. */
  promptBlock?: () => string | null | Promise<string | null>;
}

/** Looks at the screen and says why it is NOT a real input prompt (a dialog, a menu),
 *  or null when it is. An Enter on such a screen would ANSWER it: Claude Code's
 *  "Configuration error" dialog, for one, exits on Enter. */
export type SubmitBlocker = (screen: string) => string | null;

/** Claude Code's interactive menus and dialogs (the Remote Control menu, pickers, the
 *  folder-trust, browser-tools and config-error dialogs) show an "Enter to select/confirm ·
 *  Esc to …" footer, and an Enter there CHOOSES an option instead of submitting text: the fork
 *  saw a stacked `/remote-control` open its menu, where the next automatic Enter could pick one
 *  (god 03fd8c). Only the LAST lines are read: a menu that already closed can leave its words
 *  higher up, or earlier in main's output tail. Whitespace-insensitive, because some screens
 *  arrive flattened ("Entertoconfirm·Esctokeep…").
 *
 *  The renderer passes a RENDERED grid (peekTerminalTail), where a footer is on screen
 *  only while its menu is actually open. The main-process watchdog and the hidden
 *  sessions pass screenText(tail), an APPEND-ONLY output stream — so when a menu closes
 *  and Claude Code redraws the ordinary input box just below it, the old footer is still
 *  in the tail (t-591c BLOCK, Kelly). An IDLE agent then emits nothing more and its nudges
 *  would be held forever. So the footer counts as "menu open" only when NO input box was
 *  drawn AFTER it: the input box is its `❯` prompt row, its full-width `─` rule, or its
 *  "? for shortcuts" hint. On a rendered grid an open menu's footer is the last thing
 *  drawn, so nothing follows it and this still blocks. */
export const INTERACTIVE_MENU_BLOCKER: SubmitBlocker = (screen) => {
  const bottom = screen.split(/\r?\n/).slice(-12).join('\n');
  const footerRe = /Enter\s*to\s*(?:select|confirm|choose)[\s\S]{0,60}?Esc\s*to/gi;
  let footer: RegExpExecArray | null = null;
  for (let m: RegExpExecArray | null; (m = footerRe.exec(bottom)); ) footer = m;
  if (!footer) return null;
  const after = bottom.slice(footer.index + footer[0].length);
  const inputBoxAfter = /❯/.test(after) || /─{10,}/.test(after) || /\?\s*for\s+shortcuts/i.test(after);
  return inputBoxAfter ? null : 'an interactive menu is open (an Enter would choose an option)';
};

/** The one shared list every automated submit consults (t-591b); a blocker added here
 *  applies to all the writers at once and the submit logic does not change. First match
 *  wins, so order is by specificity:
 *  - t-593: Claude Code's "Configuration error" dialog (claudeConfigGuard.ts) — FIRST, so a
 *    screen that shows it fails as "config error" rather than as a generic menu; an Enter
 *    there picks "Exit", so nothing is typed onto it and no Enter is ever sent.
 *  - t-591c: any other interactive menu/dialog with an "Enter to … · Esc to …" footer. */
export const SUBMIT_BLOCKERS: SubmitBlocker[] = [configErrorBlocker, INTERACTIVE_MENU_BLOCKER];

/** How much recent pty output the writers without a terminal buffer keep as "the screen". */
export const SCREEN_TAIL_CHARS = 8192;

/** Raw terminal output as plain text for the blockers: escape sequences, OSC strings
 *  and stray control characters removed. For writers with no rendered screen (the main
 *  process, the hidden sessions) this is the recent output stream, not a grid: enough
 *  for a blocker that matches the words a dialog draws, not for layout. */
export function screenText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[P^_][^\x1b]*\x1b\\/g, '')
    .replace(/\x1b\[[0-9;?<>=!]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b./g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** Gap between the text and its Enter (unchanged: the old writers' value). */
export const ENTER_GAP_MS = 140;
/** How long after the Enter to wait for the submit hook. */
export const SUBMIT_VERIFY_MS = 1500;
export const SUBMIT_POLL_MS = 100;
/** Extra Enters when the first one did not submit (the text is never retyped). */
export const ENTER_RETRIES = 2;
/** Wait after each extra Enter. */
export const ENTER_RETRY_GAP_MS = 400;

export type SubmitOutcome = 'submitted' | 'unsubmitted' | 'unverified' | 'blocked';
export interface SubmitResult {
  outcome: SubmitOutcome;
  enters: number;
  /** 'blocked': the blocker's reason. */
  reason?: string;
  /** 'blocked': whether the text had already been typed (it then sits on the screen, unsent). */
  typed?: boolean;
}

export interface SubmitOptions {
  enterGapMs?: number;
  verifyMs?: number;
  pollMs?: number;
  retries?: number;
  retryGapMs?: number;
}

/** Hook events that prove the agent took a turn, i.e. a pending prompt was
 *  submitted. UserPromptSubmit is the direct one; the others only happen inside a
 *  turn. Status ticks are NOT here: the statusLine fires whether or not anything
 *  was submitted. */
export const SUBMIT_EVIDENCE_EVENTS: ReadonlySet<string> = new Set([
  'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'
]);

/** Which automated submissions are verified. Claude only: its UserPromptSubmit
 *  hook is the evidence, and the other TUIs (Kimi a291d62, Codex, agy) keep their
 *  measured paths untouched. Never a slash command: those can open a picker, and
 *  a retried Enter would CHOOSE an item in it. */
export function shouldVerifySubmit(provider: AgentProvider | undefined, text: string): boolean {
  const t = text.trim();
  return provider === 'claude' && t.length > 0 && !t.startsWith('/');
}

async function waitForSubmit(io: SubmitIO, windowMs: number, pollMs: number): Promise<boolean> {
  let waited = 0;
  for (;;) {
    if (await io.submitted!()) return true;
    if (waited >= windowMs) return false;
    const step = Math.min(pollMs, windowMs - waited);
    await io.sleep(step);
    waited += step;
  }
}

/** Write `payload` (already shaped by pastePayloadFor), then its Enter, then, when
 *  `io.submitted` is given, wait for evidence of the submit and re-send ONLY the
 *  Enter if there is none. A failed write rejects (a dead pty), as before. */
export async function typeAndSubmit(
  io: SubmitIO,
  payload: string,
  opts: SubmitOptions = {}
): Promise<SubmitResult> {
  const enterGapMs = opts.enterGapMs ?? ENTER_GAP_MS;
  const verifyMs = opts.verifyMs ?? SUBMIT_VERIFY_MS;
  const pollMs = opts.pollMs ?? SUBMIT_POLL_MS;
  const retries = opts.retries ?? ENTER_RETRIES;
  const retryGapMs = opts.retryGapMs ?? ENTER_RETRY_GAP_MS;
  const must = async (data: string): Promise<void> => {
    const r = await io.write(data);
    if (!r?.ok) throw new Error(r?.error ?? 'pty write failed');
  };
  // Is the screen a real input prompt? Asked before the text and before EVERY Enter.
  // A screen that cannot be read is not evidence of a dialog: the check fails open.
  const blockedBy = async (): Promise<string | null> => {
    const list = io.blockers ?? SUBMIT_BLOCKERS;
    if (!io.screen || list.length === 0) return null;
    let text: string;
    try { text = await io.screen(); } catch { return null; }
    for (const blocker of list) {
      const reason = blocker(text);
      if (reason) return reason;
    }
    return null;
  };
  // A prompt starting with '/' is a slash command (Claude Code opens its command menu,
  // and an Enter there runs or picks a command instead of submitting text).
  // Before the text: one already on the prompt means the prompt is NOT empty, so nothing
  // is typed (the fork's glue: '/remote-control Michael' + the nudge). Before an Enter: a
  // slash line when OUR text is not one means we would run someone else's command.
  const typedText = payload.replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '');
  const ourSlash = typedText.trimStart().startsWith('/');
  const readBlock = async (): Promise<string | null> => {
    if (!io.promptBlock) return null;
    try { return await io.promptBlock(); } catch { return null; }
  };
  const beforeEnter = async (): Promise<string | null> => {
    const blocked = await blockedBy();
    if (blocked) return blocked;
    if (ourSlash) return null;
    const box = await readBlock();
    return box && box.startsWith('/') ? 'the prompt starts with a slash command that is not ours' : null;
  };
  let reason = await blockedBy();
  if (!reason) {
    const box = await readBlock();
    if (box && box.startsWith('/')) reason = 'a slash command is already on the prompt';
  }
  if (reason) return { outcome: 'blocked', enters: 0, reason, typed: false };
  await must(payload);
  await io.sleep(enterGapMs);
  reason = await beforeEnter();
  if (reason) return { outcome: 'blocked', enters: 0, reason, typed: true };
  await must('\r');
  let enters = 1;
  if (!io.submitted) return { outcome: 'unverified', enters };
  if (await waitForSubmit(io, verifyMs, pollMs)) return { outcome: 'submitted', enters };
  while (enters <= retries) {
    reason = await beforeEnter();
    if (reason) return { outcome: 'blocked', enters, reason, typed: true };
    // t-593f (Kelly's BLOCK on ce181cb): OUR OWN slash command is never hook-verified — no
    // UserPromptSubmit fires for one — so waitForSubmit above always times out and this loop
    // would otherwise fire BLIND Enters onto whatever is on the prompt now: an empty box after
    // the command already ran, or text a PERSON has started typing (which the Enter would then
    // submit to god). Retry ONLY while the box still shows OUR slash — the absorbed-Enter case
    // this whole path exists for. An empty, different, or UNREADABLE box means the command has
    // left the prompt: stop and report 'unverified' rather than send an Enter we cannot justify.
    // (Non-slash text is settled by its hook and never reaches here in that state.)
    if (ourSlash) {
      const box = await readBlock();
      if (box === null || box.trim() !== typedText.trim()) return { outcome: 'unverified', enters };
    }
    // ONLY the Enter. The text is still on the prompt; typing it again is the pile-up.
    await must('\r');
    enters++;
    if (await waitForSubmit(io, retryGapMs, pollMs)) return { outcome: 'submitted', enters };
  }
  return { outcome: 'unsubmitted', enters };
}

export type DeliveryLogKind = 'nudge' | 'deliver' | 'deliver-unsubmitted' | 'deliver-blocked' | 'deliver-failed' | 'god-boot-draft-stuck';
export type DeliveryPath = 'renderer' | 'watchdog';

/** One log.jsonl delivery event. Never the message text: its length and whether it
 *  was an inbox nudge are enough to tell what happened. */
export interface DeliveryLogEvent {
  kind: DeliveryLogKind;
  path: DeliveryPath;
  agentId: string;
  nudge?: boolean;
  outcome?: SubmitOutcome;
  enters?: number;
  chars?: number;
  messageId?: string;
  ids?: string[];
  late?: boolean;
  /** 'deliver-blocked': the blocker's reason (bounded, no control characters). */
  reason?: string;
  /** t-751 'deliver-failed': the message's failed writes so far (persisted across launches), and whether it was dropped. */
  attempts?: number;
  dropped?: boolean;
}

const KINDS: ReadonlySet<string> = new Set(['nudge', 'deliver', 'deliver-unsubmitted', 'deliver-blocked', 'deliver-failed', 'god-boot-draft-stuck']);
const OUTCOMES: ReadonlySet<string> = new Set(['submitted', 'unsubmitted', 'unverified', 'blocked']);
const SAFE_ID = /^[A-Za-z0-9._:-]{1,120}$/;

/** Validate a delivery event for log.jsonl. The renderer's copy arrives over IPC,
 *  so only known kinds and fields pass, each type-checked and bounded; the path is
 *  fixed by the caller, never taken from the event. */
export function sanitizeDeliveryLog(raw: unknown, path: DeliveryPath): DeliveryLogEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== 'string' || !KINDS.has(r.kind)) return null;
  if (typeof r.agentId !== 'string' || !SAFE_ID.test(r.agentId)) return null;
  const out: DeliveryLogEvent = { kind: r.kind as DeliveryLogKind, path, agentId: r.agentId };
  if (typeof r.nudge === 'boolean') out.nudge = r.nudge;
  if (typeof r.outcome === 'string' && OUTCOMES.has(r.outcome)) out.outcome = r.outcome as SubmitOutcome;
  if (Number.isInteger(r.enters) && (r.enters as number) >= 0 && (r.enters as number) <= 10) out.enters = r.enters as number;
  if (Number.isInteger(r.chars) && (r.chars as number) >= 0 && (r.chars as number) <= 1_000_000) out.chars = r.chars as number;
  if (typeof r.messageId === 'string' && SAFE_ID.test(r.messageId)) out.messageId = r.messageId;
  if (Array.isArray(r.ids)) {
    const ids = r.ids.filter((x): x is string => typeof x === 'string' && SAFE_ID.test(x)).slice(0, 20);
    if (ids.length) out.ids = ids;
  }
  if (typeof r.late === 'boolean') out.late = r.late;
  if (Number.isInteger(r.attempts) && (r.attempts as number) >= 1 && (r.attempts as number) <= 100) out.attempts = r.attempts as number;
  if (typeof r.dropped === 'boolean') out.dropped = r.dropped;
  if (typeof r.reason === 'string') {
    const reason = r.reason.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (reason) out.reason = reason;
  }
  return out;
}
