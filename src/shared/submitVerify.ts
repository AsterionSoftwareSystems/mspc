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

/** t-2078: the `reason` on a 'blocked' outcome when a slash command is already on the
 *  prompt (t-851's refusal — nothing is typed into or over it). Exported so a caller can
 *  tell THIS refusal apart from the others without matching the string a second time. */
export const SLASH_ON_PROMPT_REASON = 'a slash command is already on the prompt';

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
export interface MenuScan {
  /** The footer text that matched, bounded by the pattern itself (the fixed "Enter to … Esc to"
   *  words plus at most 60 characters between them), so it can carry no message text. */
  footer: string;
  /** Whether an input box was drawn AFTER that footer — the single input to the verdict. */
  inputBoxAfter: boolean;
}

/** t-853: the scan behind INTERACTIVE_MENU_BLOCKER, exported so the REFUSAL can be logged with the
 *  evidence it was based on. Measured need: of 176 logged menu refusals, not one could be
 *  attributed, because the event carried the reason and nothing else — and "the menu really is
 *  open" and "the detector is wrong on an append-only stream" produce an identical record. The two
 *  are told apart by exactly these two facts, so they travel with the refusal the way t-851's verb
 *  does. Returns null when no footer matched, i.e. when this blocker has nothing to say. */
export function scanInteractiveMenu(screen: string): MenuScan | null {
  const bottom = screen.split(/\r?\n/).slice(-12).join('\n');
  const footerRe = /Enter\s*to\s*(?:select|confirm|choose)[\s\S]{0,60}?Esc\s*to/gi;
  let footer: RegExpExecArray | null = null;
  for (let m: RegExpExecArray | null; (m = footerRe.exec(bottom)); ) footer = m;
  if (!footer) return null;
  const after = bottom.slice(footer.index + footer[0].length);
  return { footer: footer[0], inputBoxAfter: drawsInputBox(after) };
}

/** The engine's own input box, as drawn: its `❯` prompt row, its full-width `─` rule, or its
 *  "? for shortcuts" hint. Extracted from scanInteractiveMenu (unchanged) so t-2109's password
 *  scan asks the SAME question with the same answer: both rules mean "this screen stopped
 *  waiting for the thing we matched, the engine is waiting instead", and two copies of that
 *  test would drift the first time a TUI changed its box. */
export function drawsInputBox(s: string): boolean {
  return /❯/.test(s) || /─{10,}/.test(s) || /\?\s*for\s+shortcuts/i.test(s);
}

/** t-2109: how many trailing lines count as "the prompt that is waiting RIGHT NOW". A password
 *  prompt that scrolled away is not waiting for an answer, and matching one higher up would hold
 *  every later delivery to that agent forever. */
const PASSWORD_TAIL_LINES = 4;

/** t-2109: the word a password prompt is built around, in the languages sudo ships translations
 *  for. The vocabulary is the weak half of the rule on purpose — the LINE SHAPE (ends in a colon
 *  with nothing after it) and sudo's own `[sudo]` prefix carry the weight, because `sudo` is
 *  localized (`[sudo] contraseña para neindev8:`) while the bracket is part of its format string
 *  and is not. */
const PASSWORD_WORD = /(?:password|passwd|passphrase|contrase|senha|mot de passe|passwort|kennwort)/i;

export interface PasswordScan {
  /** The matched line, trimmed and bounded, for evidence. NEVER the typed secret: a password
   *  prompt is what the program PRINTED, and sudo does not echo what is typed into it. */
  prompt: string;
  /** Whether the engine's input box was drawn AFTER it — then the prompt is answered or gone. */
  inputBoxAfter: boolean;
}

/**
 * t-2109: is a password / passphrase prompt sitting on this screen, waiting for an answer?
 *
 * The incident (0.4.676, a freshly installed ThinkCentre with no node and no claude): the engine
 * CLI was missing, so spawnAgentCore ran the install ladder IN the agent's PTY — which downloaded
 * Node and asked for the sudo password. The renderer called that PTY ready (it had produced
 * output, which an installer does plenty of) and pasted god's onboarding prompt into it. sudo read
 * "You're online as Michael…" as the password three times and the install died with "maximum 3
 * incorrect authentication attempts". The text was never typed into an engine at all.
 *
 * Three rules, each on a single tail line:
 *   1. `[sudo]` anywhere in it — sudo's prompt prefix, the one part of it that is not translated.
 *   2. it ENDS with a colon and contains a password word — `Password:`, `[sudo] password for x:`,
 *      `Enter passphrase for key '/home/u/.ssh/id_ed25519':`, `Contraseña:`.
 *   3. it reports incorrect attempts — we have already spent some of a 3-strike budget, and the
 *      only thing more typing can do is spend the rest.
 */
export function scanPasswordPrompt(screen: string): PasswordScan | null {
  const lines = screen.split(/\r?\n/);
  // A rendered grid pads everything below the cursor with blank rows, so the prompt is the last
  // NON-EMPTY line, not the last line.
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  const tail = lines.slice(-PASSWORD_TAIL_LINES);
  let hit = -1;
  for (let i = 0; i < tail.length; i++) {
    const line = tail[i];
    const asks = /\[sudo\]/i.test(line)
      || (/:\s*$/.test(line) && PASSWORD_WORD.test(line))
      || /\d+\s+incorrect\s+(?:password|authentication)\s+attempts?/i.test(line);
    if (asks) hit = i;
  }
  if (hit === -1) return null;
  return {
    prompt: tail[hit].trim().slice(0, 80),
    inputBoxAfter: drawsInputBox(tail.slice(hit + 1).join('\n'))
  };
}

/** t-2109: the `reason` when a password prompt is waiting. A FIXED string that carries no screen
 *  text, unlike the menu footer: the matched line routinely names the machine's user
 *  (`[sudo] password for neindev8:`), and this reason is written into log.jsonl. The line itself
 *  stays available through scanPasswordPrompt for anyone who wants the evidence. */
export const PASSWORD_PROMPT_REASON = 'a password prompt is waiting (an Enter would answer it)';

/** t-2109: never type into, and never send an Enter to, a screen asking for a password. */
export const PASSWORD_PROMPT_BLOCKER: SubmitBlocker = (screen) => {
  const scan = scanPasswordPrompt(screen);
  if (!scan || scan.inputBoxAfter) return null;
  return PASSWORD_PROMPT_REASON;
}

export const INTERACTIVE_MENU_BLOCKER: SubmitBlocker = (screen) => {
  const scan = scanInteractiveMenu(screen);
  if (!scan) return null;
  return scan.inputBoxAfter ? null : 'an interactive menu is open (an Enter would choose an option)';
};

/** The one shared list every automated submit consults (t-591b); a blocker added here
 *  applies to all the writers at once and the submit logic does not change. First match
 *  wins, so order is by specificity:
 *  - t-593: Claude Code's "Configuration error" dialog (claudeConfigGuard.ts) — FIRST, so a
 *    screen that shows it fails as "config error" rather than as a generic menu; an Enter
 *    there picks "Exit", so nothing is typed onto it and no Enter is ever sent.
 *  - t-591c: any other interactive menu/dialog with an "Enter to … · Esc to …" footer.
 *  - t-2109: a sudo/password prompt — SECOND, ahead of the menu blocker. It belongs above the
 *    menu rule because a real sudo screen can carry an "Enter to …" footer from whatever drew
 *    last, and a password refusal logged as "a menu is open" sends the next reader of log.jsonl
 *    to the wrong failure entirely. It is NOT put above the config-error blocker: that one is
 *    first by god's requirement (t-593 stage 2) and the two cannot both match — claude's own
 *    dialog and the install ladder's sudo prompt are different programs on different screens —
 *    so taking the top slot would overrule a reviewed decision for no behaviour at all. What
 *    matters is that this is the only blocker that can fire on a PTY running no engine (the
 *    install ladder's shell), which is where the 0.4.676 clean-install failure happened. */
export const SUBMIT_BLOCKERS: SubmitBlocker[] = [configErrorBlocker, PASSWORD_PROMPT_BLOCKER, INTERACTIVE_MENU_BLOCKER];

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
/** t-851 (Jim's review): how long to wait for the TUI to ECHO our text into the input box before
 *  sending its Enter. The box is xterm's buffer and only pty OUTPUT updates it, so a busy TUI has
 *  drawn nothing yet and the box still reads as the EMPTY prompt it was BEFORE we typed — which an
 *  "empty box means submitted" check reads as success for a command that never went in. */
export const ECHO_WAIT_MS = 1000;
/** Extra Enters when the first one did not submit (the text is never retyped). */
export const ENTER_RETRIES = 2;
/** Wait after each extra Enter. */
export const ENTER_RETRY_GAP_MS = 400;
/** t-896: how long a hold on an 'unverified' delivery waits for generic positive evidence
 *  (see `awaitDraftConsumed`) before releasing it anyway. Claude's own hook-verified path
 *  already spends up to SUBMIT_VERIFY_MS (1500) plus two backed-off retries (400 + 800 =
 *  1200) in the worst case — about 2700 ms — before it knows the answer either way. This
 *  gives a generic/slower TUI (no hook, only the screen) a bit more than double that
 *  headroom, since a screen redraw can lag a hook by an unknown amount: rounded to 6000 ms.
 *  Bounded on purpose (t-896, god's decision): an INDEFINITE hold for a provider with no
 *  verification at all (Codex, Kimi) would make their delivery never complete, which is a
 *  worse failure than the accumulation bug this exists to fix. */
export const DRAFT_HOLD_TIMEOUT_MS = 6000;

export type SubmitOutcome = 'submitted' | 'unsubmitted' | 'unverified' | 'blocked';
export interface SubmitResult {
  outcome: SubmitOutcome;
  enters: number;
  /** 'blocked': the blocker's reason. */
  reason?: string;
  /** 'blocked': whether the text had already been typed (it then sits on the screen, unsent). */
  typed?: boolean;
  /** t-851 'blocked' by a slash command on the prompt: that command's VERB (`/compact`), bounded.
   *  The log never carries message text, and without this the reason says a slash command is in
   *  the way while naming neither which one nor whose — so 19 measured episodes could not be
   *  attributed to the compaction or to god's boot `/remote-control`. The verb is the smallest
   *  thing that separates them and carries no message content. */
  boxVerb?: string;
  /** t-853 'blocked' by an interactive menu: the footer that matched and whether an input box was
   *  drawn after it. Same purpose as boxVerb one field up — a refusal nobody can attribute is a
   *  refusal nobody can fix. Present only when a footer was found, so an unrelated block (the
   *  config-error dialog, a slash command) carries neither. */
  menuFooter?: string;
  inputBoxAfter?: boolean;
  /** t-858: what the echo observer saw. Attached by `withEcho` — which the CALLER invokes (see
   *  useHive's submitToPty) — and never by a return path of typeAndSubmit: a measurement must not
   *  reshape the decisions of the function it measures, and threading a field through ten verified
   *  exits to carry a duration is the wrong trade.
   *  Nothing in the DELIVERY logic reads either field. `echoLogFields` reads `echoMs`, but only to
   *  decide whether a sample exists at all; no branch that types, submits, retries or gives up ever
   *  consults them. (This sentence used to say "nothing in submitVerify reads either field", which
   *  Kelly's gate made false when the conversion moved in here as a testable helper.) */
  echoMs?: number;
  echoTimedOut?: boolean;
}

/** t-858 (Kelly's gate): attach an echo observation to a result. Pure and exported because the
 *  CONVERSION from observation to logged fact had no pin at all: submitToPty is not exported and
 *  useHive's tests are text pins that never touched these lines, so inverting `echoTimedOut` — the
 *  single field that says whether the wait ran out — survived the whole suite, 92/92. t-866 would
 *  then decide whether 1000 ms is enough from data that means the opposite of what it says.
 *  `!echo.echoed` is written once, here, where a test can reach it. */
export function withEcho(result: SubmitResult, echo: { ms: number; echoed: boolean } | undefined): SubmitResult {
  if (!echo) return result;
  return { ...result, echoMs: echo.ms, echoTimedOut: !echo.echoed };
}

/** t-858: the echo fields of a delivery log event, or nothing when the wait never ran. Absent is NOT
 *  the same as 0 ms: 0 means an instant echo, absent means there was no wait to measure, and the
 *  shape of that distribution is what t-866 reads. */
export function echoLogFields(result: SubmitResult | undefined): { echoMs?: number; echoTimedOut?: boolean } {
  if (!result || result.echoMs === undefined) return {};
  return { echoMs: result.echoMs, echoTimedOut: result.echoTimedOut };
}

/** The leading verb of a slash command, safe to log: no arguments (they are message content),
 *  no control characters, 32 chars at most. `''` when the text is not a slash command. */
export function slashVerb(box: string): string {
  const first = box.trimStart().split(/[\s\u00a0]/, 1)[0] ?? '';
  if (!first.startsWith('/')) return '';
  return first.replace(/[^A-Za-z0-9/_:.-]/g, '').slice(0, 32);
}

export interface SubmitOptions {
  enterGapMs?: number;
  echoWaitMs?: number;
  verifyMs?: number;
  pollMs?: number;
  retries?: number;
  retryGapMs?: number;
  /** t-858: observe the ECHO wait. Called exactly once, and only when the wait actually ran (the
   *  slash path with a readable prompt block), with how long it took and whether the text appeared.
   *  PURELY an observer: optional, its result is discarded, and nothing in this function reads it —
   *  so instrumentation cannot change what the function decides. It exists because the question
   *  t-858 asks (is ECHO_WAIT_MS = 1000 enough, or should the wait be dynamic?) has no data behind
   *  it: the echo wait ships in 0.4.657 and no build that has ever run contains it, so the 14259
   *  `unverified` events in log.jsonl are all from the PRE-fix blind-Enter path and say nothing
   *  about this one. A log written by a build that lacks the condition cannot speak about it. */
  onEcho?: (info: { ms: number; echoed: boolean }) => void;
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

async function waitForSubmit(
  settled: () => boolean | Promise<boolean>,
  io: SubmitIO,
  windowMs: number,
  pollMs: number
): Promise<boolean> {
  let waited = 0;
  for (;;) {
    if (await settled()) return true;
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
  const echoWaitMs = opts.echoWaitMs ?? ECHO_WAIT_MS;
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
  // t-853: the menu evidence for the refusal we are about to report, taken from the SAME text the
  // blocker read rather than re-read afterwards — a second read of an append-only tail is a
  // different screen, and evidence from a different screen is worse than none.
  //
  // It cannot go stale, and the reason is structural rather than careful: it is written ONLY when a
  // blocker fires, and every caller returns immediately on the first refusal, so at most one
  // refusal is ever observed per call. (Measured, because the first version of this comment said
  // "overwritten on each call", which implied a second write that cannot happen: a mutant that
  // keeps only the FIRST scan changes nothing and survives the whole suite. A guard for an
  // unreachable case would have been dead code dressed as caution.)
  let menuScan: MenuScan | null = null;
  const blockedBy = async (): Promise<string | null> => {
    const list = io.blockers ?? SUBMIT_BLOCKERS;
    if (!io.screen || list.length === 0) return null;
    let text: string;
    try { text = await io.screen(); } catch { return null; }
    for (const blocker of list) {
      const reason = blocker(text);
      if (reason) { menuScan = scanInteractiveMenu(text); return reason; }
    }
    return null;
  };
  /** The evidence fields for a blocked return, empty unless a footer was found. */
  const menuFields = (): { menuFooter?: string; inputBoxAfter?: boolean } =>
    menuScan ? { menuFooter: menuScan.footer, inputBoxAfter: menuScan.inputBoxAfter } : {};
  // A prompt starting with '/' is a slash command (Claude Code opens its command menu,
  // and an Enter there runs or picks a command instead of submitting text).
  // Before the text: one already on the prompt means the prompt is NOT empty, so nothing
  // is typed (the fork's glue: '/remote-control Michael' + the nudge). Before an Enter: a
  // slash line when OUR text is not one means we would run someone else's command.
  const typedText = payload.replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '');
  const ourSlash = typedText.trimStart().startsWith('/');
  const readBlock = (): Promise<string | null> => readPromptBlock(io);
  let foreignVerb = '';
  const beforeEnter = async (): Promise<string | null> => {
    const blocked = await blockedBy();
    if (blocked) return blocked;
    if (ourSlash) return null;
    const box = await readBlock();
    if (!box || !box.startsWith('/')) return null;
    foreignVerb = slashVerb(box);
    return 'the prompt starts with a slash command that is not ours';
  };
  // t-851: OUR OWN slash command fires no UserPromptSubmit, so the hook can never prove it
  // submitted — and that is why verification was switched off for the whole class
  // (shouldVerifySubmit), which also switched off the ONLY thing that recovers an absorbed
  // Enter. The box is the evidence the hook cannot give: a slash command that submitted is no
  // longer in the input box. An UNREADABLE box proves nothing either way, so it never counts as
  // submitted — the loop below then stops rather than fire an Enter it cannot justify.
  // EMPTY, specifically — not merely "different". A box holding someone ELSE's text does not
  // prove our command ran: a person can select-all and replace it, and then reporting 'submitted'
  // would acknowledge a compaction that never happened and latch out every future one, which is
  // the very bug this card is about. Empty means our text left and nothing took its place.
  // The box is COMPARED WITHOUT WHITESPACE, for the reason pendingStillOnPrompt already gives
  // ("a wrapped prompt breaks its lines anywhere"): promptBlockFromRows joins the box's rows with a
  // space and squashes runs of whitespace, so a payload that WRAPPED comes back with a space the
  // text never had. Measured at 80 columns: `/compact Keep the current task…` reads back as
  // "…and file pat hs in play…", because the wrap fell inside "paths". An equality test calls that
  // someone else's text and refuses to retry — which loses the one payload that matters, since the
  // real compaction is 113 characters and wraps at any width below 114. (The same equality in
  // t-593f's loop is why that retry could only ever have worked for the 23-character boot
  // /remote-control.)
  const squash = (t: string): string => t.replace(/\s+/g, '');
  const ourSquashed = squash(typedText);
  const ourSlashSubmitted = async (): Promise<boolean> => {
    const box = await readBlock();
    return box !== null && squash(box) === '';
  };
  // For our own slash the box OUTRANKS the hook, because the hook provably never fires for one
  // (t-593f logged a real success as 'unsubmitted' for exactly this reason). Everything else
  // keeps the hook, and a caller that gives neither keeps the old unverified path.
  const settled: (() => boolean | Promise<boolean>) | undefined =
    ourSlash && io.promptBlock ? ourSlashSubmitted : io.submitted;
  let reason = await blockedBy();
  let boxVerb = '';
  if (!reason) {
    const box = await readBlock();
    if (box && box.startsWith('/')) {
      reason = SLASH_ON_PROMPT_REASON;
      boxVerb = slashVerb(box);
    }
  }
  if (reason) return { outcome: 'blocked', enters: 0, reason, typed: false, ...(boxVerb ? { boxVerb } : {}), ...menuFields() };
  await must(payload);
  // t-851 C1 (Jim's review — a real bug in the first cut of this fix): the box is xterm's BUFFER,
  // and only pty OUTPUT updates it; in raw mode the TUI is the only echo. In the very trigger this
  // card documents — the TUI reads the text and its Enter as ONE chunk — the TUI has drawn nothing
  // by the 140 ms gap, so the box still reads as the EMPTY prompt it was BEFORE we typed. "Empty
  // box means submitted" then reports SUCCESS for a command sitting unsent on the prompt, the
  // caller acknowledges it and writes the compaction latch: the same hole, moved one step along.
  // (Jim's probe: a 300 ms stall > the 140 ms gap gave outcome=submitted, enters=1, nothing sent.)
  // So an empty box only counts once we have SEEN our text in it. Waiting for the echo also
  // attacks the TRIGGER, because an Enter sent after it cannot be read in the same chunk as the
  // text. A fake that writes the box synchronously inside write() cannot see any of this.
  /** t-858: hand the observer one sample, and never let a throw from it reach the delivery.
   *  No once-guard: waitForEcho is called from exactly ONE place and each report below is followed
   *  immediately by a return, so a second call is unreachable. A guard was written first and a
   *  mutant proved it dead — removing it did not move a single test. If a second wait is ever added,
   *  reinstate it, because two samples per delivery would double-count the distribution this exists
   *  to measure. The try/catch, by contrast, IS reachable and test (d) kills its removal. */
  const report = (ms: number, ok: boolean): void => {
    try { opts.onEcho?.({ ms, echoed: ok }); } catch { /* an observer must never break a delivery */ }
  };
  const waitForEcho = async (): Promise<boolean> => {
    let waited = 0;
    for (;;) {
      const box = await readBlock();
      // t-858: report, then answer exactly as before. The two `report` calls are the only addition;
      // the returned value and every path below it are untouched.
      if (box !== null && squash(box).includes(ourSquashed)) { report(waited, true); return true; }
      if (waited >= echoWaitMs) { report(waited, false); return false; }
      const step = Math.min(pollMs, echoWaitMs - waited);
      await io.sleep(step);
      waited += step;
    }
  };
  const echoed = settled === ourSlashSubmitted ? await waitForEcho() : true;
  await io.sleep(enterGapMs);
  reason = await beforeEnter();
  if (reason) return { outcome: 'blocked', enters: 0, reason, typed: true, ...(foreignVerb ? { boxVerb: foreignVerb } : {}), ...menuFields() };
  await must('\r');
  let enters = 1;
  if (!settled) return { outcome: 'unverified', enters };
  // No echo: the box never showed our text, so its emptiness says nothing about our command. Not
  // evidence either way — and NOT a success the caller may acknowledge and latch.
  if (!echoed) return { outcome: 'unverified', enters };
  if (await waitForSubmit(settled, io, verifyMs, pollMs)) return { outcome: 'submitted', enters };
  while (enters <= retries) {
    reason = await beforeEnter();
    if (reason) return { outcome: 'blocked', enters, reason, typed: true, ...(foreignVerb ? { boxVerb: foreignVerb } : {}), ...menuFields() };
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
      // t-851: an unreadable box still stops the loop (an Enter we cannot justify), but a box
      // that no longer shows our text is the SUBMIT, not an unknown: reporting 'unverified'
      // there is what made a real success indistinguishable from a stuck prompt, so the caller
      // acknowledged both and wrote the compaction latch for both.
      if (box === null) return { outcome: 'unverified', enters };
      // An EMPTY box is the submit (t-851): our command left the prompt and nothing replaced it.
      // Reporting 'unverified' here is what made a real success indistinguishable from a stuck
      // prompt, so the caller acknowledged both and wrote the compaction latch for both.
      if (squash(box) === '') return { outcome: 'submitted', enters };
      // Our command is STILL there — wrapped, or carrying the absorbed Enter's newline, or with the
      // command menu's rows drawn under it. CONTAINS, whitespace-insensitive, for the reason above.
      // Anything else is someone ELSE's text: our command is gone but we cannot prove it RAN, and
      // an Enter here would submit their half-typed line (t-593f B, unchanged).
      if (!squash(box).includes(ourSquashed)) return { outcome: 'unverified', enters };
    }
    // ONLY the Enter. The text is still on the prompt; typing it again is the pile-up.
    await must('\r');
    // t-851: BACKOFF, not the same gap twice. The first retry waits retryGapMs, the next twice
    // that: a TUI that was busy when our Enter arrived is usually busy 400 ms later too, and the
    // old fixed gap spent both retries inside the same stall. The text is never retyped, so a
    // longer wait costs nothing but time.
    const gap = retryGapMs * 2 ** (enters - 1);
    enters++;
    if (await waitForSubmit(settled, io, gap, pollMs)) return { outcome: 'submitted', enters };
  }
  return { outcome: 'unsubmitted', enters };
}

/** t-2081 (Jim's P3): the ONE place that turns an optional `promptBlock` reader into the
 *  three-state answer the callers actually branch on — the box's text, or `null` for
 *  UNREADABLE (no reader at all, or the reader threw). It existed as two identical private
 *  copies, in `typeAndSubmit` and in `retryUnsubmittedEnter`, and while mutating one of them
 *  Jim hit the near-miss that two identical lines invite. An unreadable box must never read
 *  as `''`: empty is evidence (nothing of ours is on the prompt), unreadable is the absence
 *  of evidence, and the two lead opposite ways. */
async function readPromptBlock(
  io: { promptBlock?: () => string | null | Promise<string | null> }
): Promise<string | null> {
  if (!io.promptBlock) return null;
  try { return await io.promptBlock(); } catch { return null; }
}

/** t-896: the last 16 non-whitespace characters of `text`, for a loose "is this still
 *  visible" match against a screen — the same bound `pendingTail` (terminalAutomation.ts,
 *  renderer-only) already uses for the Claude-box case, duplicated here in bounded, plain
 *  form so BOTH writers (renderer, main) can use it without either depending on the
 *  other's xterm-flavored module. A wrapped or re-flowed line breaks anywhere, so the tail
 *  is compared with whitespace squashed out, not verbatim. */
export function draftTail(text: string): string {
  return text.replace(/\s+/g, '').slice(-16);
}

/** t-896: generic, provider-agnostic positive evidence that a typed draft was taken —
 *  the FLOOR evidence every TUI gets, since it needs no box layout, no rule rows, no
 *  hook: does `screen` (whatever recent text the caller can offer — a rendered tail for
 *  the renderer, a raw output tail for main) still contain what we typed? Once it does
 *  not, the draft is "consumed": submitted, or scrolled away by new output — either way,
 *  something happened after our Enter, so the next queued item may go out. An empty
 *  `tail` (nothing meaningful was typed) is never "still visible": there is nothing to
 *  find evidence for. */
export function draftConsumedByScreen(screen: string, tail: string): boolean {
  if (!tail) return true;
  return !screen.replace(/\s+/g, '').includes(tail);
}

/** t-2078: is the text sitting in the input `box` right now OUR OWN leftover from an earlier,
 *  unsuccessful attempt to deliver EXACTLY `typed`? A stuck delivery retries the same queue head
 *  every flush (nothing acknowledges it on a 'blocked' outcome), so if the box still holds what
 *  THIS attempt was about to send, that is unambiguously ours -- never a stranger's command
 *  (t-851's "already a slash command on the prompt" refusal stays deliberate for everything
 *  else; this function exists to tell the two apart, not to loosen that refusal).
 *
 * Compared against the INPUT BOX specifically, read fresh at the call site -- never against a
 * wider output tail or a renderer-tracked flag. A flag can desync from the real screen (two
 * independently-maintained pieces of state can drift, as t-2021's own hypothesis (ii) about a
 * related desync already notes); a wider tail risks matching a transcript ECHO of an
 * already-submitted message rather than the live prompt (the same risk t-2021 flags for its own
 * 40-line scan).
 *
 * t-2078 P3 (Jim's re-check): whitespace-squashed EQUALITY, not a bounded-16-char-tail
 * "contains" check (t-896's draftConsumedByScreen/draftTail, built for a WIDER output tail
 * where the exact text could have scrolled past with other content around it) -- the box IS
 * the whole prompt here, not a wider tail, so a foreign command sharing a box with a
 * coincidental fragment of our own tail can never pass for a full match.
 *
 * An empty `typed` (nothing recorded, or only whitespace) is EXPLICITLY never evidence either
 * way, same as an unreadable box (`null`) -- never clear on uncertain evidence, the fail-safe
 * direction every other box read in this module takes. */
export function isOwnLeftoverOnPrompt(box: string | null, typed: string): boolean {
  if (box === null) return false;
  const stripped = typed.replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '');
  if (!stripped.trim()) return false;
  return box.replace(/\s+/g, '') === stripped.replace(/\s+/g, '');
}

/** t-896: poll `screen()` until our typed text is no longer found in it (see
 *  `draftConsumedByScreen`) or `timeoutMs` elapses. This is the FLOOR evidence behind
 *  the bounded hold on an 'unverified' outcome (god's decision on t-896): Claude's own
 *  hook remains the STRONGER evidence when it exists and is unaffected by this — this
 *  function is what a provider with no hook (Codex, Kimi) gets instead. A `screen()`
 *  that throws is treated as "still there" for that one poll (never let a broken screen
 *  read manufacture false positive evidence), the same fail-safe direction the rest of
 *  this module already takes for a screen it cannot read. */
export async function awaitDraftConsumed(
  screen: () => string | Promise<string>,
  typedText: string,
  opts: {
    timeoutMs?: number; pollMs?: number; sleep: (ms: number) => Promise<void>;
    /** t-2138: stronger positive evidence when the caller has it (the engine's own record of a
     *  turn starting). True ends the wait as consumed; a throw counts as "no evidence". */
    evidence?: () => boolean | Promise<boolean>;
    /** t-2138 (Jim's F2): the nudge's own id marker (hiveNudge.nudgeMarker). draftTail is the
     *  last 16 characters, and every nudge ends with the same sentence, so the echo of ANY
     *  earlier nudge read as "our draft is still there" — the hold ran out and was released
     *  (ryan: 596 released vs 59 consumed). With a marker, only text naming THESE ids counts.
     *  Same anchoring rule as retryUnsubmittedEnter's t-2081 marker. */
    marker?: string;
  }
): Promise<{ consumed: boolean; ms: number }> {
  const timeoutMs = opts.timeoutMs ?? DRAFT_HOLD_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? SUBMIT_POLL_MS;
  const squashedMarker = opts.marker ? opts.marker.replace(/\s+/g, '') : '';
  const tail = squashedMarker && typedText.replace(/\s+/g, '').includes(squashedMarker) ? squashedMarker : draftTail(typedText);
  let waited = 0;
  for (;;) {
    let stillThere = true;
    try { stillThere = !draftConsumedByScreen(await screen(), tail); } catch { /* fails safe: still there */ }
    if (stillThere && opts.evidence) { try { if (await opts.evidence()) stillThere = false; } catch { /* no evidence */ } }
    if (!stillThere) return { consumed: true, ms: waited };
    if (waited >= timeoutMs) return { consumed: false, ms: waited };
    const step = Math.min(pollMs, timeoutMs - waited);
    await opts.sleep(step);
    waited += step;
  }
}

/**
 * t-2021: the recovery a plain 'unsubmitted' outcome never had.
 *
 * typeAndSubmit already retries the Enter a couple of times, FAST (ENTER_RETRIES, a few
 * hundred ms) before giving up with 'unsubmitted' — that retry is about a TUI that read the
 * text and the Enter as one chunk a moment ago. This is the SLOW, patient half, tried only
 * once the fast one has already given up: a CLI that absorbed the Enter for some longer-lived
 * reason (a redraw storm, a background task, an update banner) may still recover on its own
 * given minutes, not milliseconds.
 *
 * The human's own call on what happens if it keeps not working (t-2021, overriding an earlier
 * bounded-then-alert design): no stuck-agent card, no human intervention — press Enter again,
 * forever, on an unbounded backoff, until there is evidence of a submit or the prompt is empty.
 * Oscar/Stanley/Jim sat stuck ~19h on the OLD behaviour (nothing but a hook ever released the
 * hold, and the CLI in question never fired one again) — this never again waits on a hook that
 * might not come; it keeps trying.
 *
 * Both automated writers (main's nudgeWorker, the renderer's queue drain) call this as a
 * CONTINUATION after typeAndSubmit already returned 'unsubmitted' — never from inside
 * typeAndSubmit itself, so its own contract (resolves in at most a couple of seconds) does not
 * change for anything that already depends on that timing.
 *
 * Each round: wait out the backoff, then check the hook (`submitted`) — the strongest evidence,
 * checked first so it can end the retry even on a round that would otherwise be skipped. Then
 * check whether the screen shows a dialog/menu right now: an Enter there would ANSWER it, not
 * submit our draft, so THIS round sends nothing and waits for the next one — never gives up,
 * just tries again later. ONLY once neither applies does it check whether our own text has left
 * the screen with no hook ('empty' — not a confirmed submit, since someone or something else
 * could have cleared it, but there is nothing left here to retry an Enter onto either way): this
 * check deliberately comes AFTER the dialog check, never before, because a dialog's own text
 * naturally does not contain our draft either — checking "is it still there" first would read a
 * dialog covering it as the prompt going empty, and give up on exactly the case the human was
 * explicit about never giving up on. Otherwise resend the Enter — ONLY the Enter, the text is
 * never retyped, which is the one thing this exists to never do again — and loop.
 *
 * Always RESOLVES, never rejects (angela R1): a write failure (a removed session —
 * `ptyManager.write` returns `{ok:false}`) ends the retry with `'write-failed'` instead of
 * throwing, so the caller's completion handler — the one place that lifts the hold — always
 * runs. An unguarded rejection here would leave the hold stuck exactly the way the bug this
 * card fixes did, just moved one layer down.
 */
export const UNSUBMITTED_RETRY_BACKOFF_MS: readonly number[] = [10_000, 30_000, 60_000, 120_000];

export interface RetryUnsubmittedIO {
  write(data: string): PtyWriteResult | Promise<PtyWriteResult>;
  sleep(ms: number): Promise<void>;
  /** Evidence a submit landed since the retry started (the same hook check typeAndSubmit's
   *  `submitted` uses). */
  submitted: () => boolean | Promise<boolean>;
  /** The screen as plain text, read before every Enter so a dialog is never answered (same
   *  contract as SubmitIO.screen). */
  screen?: () => string | Promise<string>;
  blockers?: readonly SubmitBlocker[];
  /** t-2081: the INPUT BOX, when the caller can read one (the renderer can; main's watchdog
   *  has only a raw output tail). This is the evidence that settles "is our draft still on the
   *  prompt?" — see `stillOurs` below for why the 40-line screen cannot. */
  promptBlock?: () => string | null | Promise<string | null>;
  /** Logged once per round (god: "Log each retry… without creating cards") — `skippedReason`
   *  present only when the round sent nothing because the screen showed a dialog/menu. Never
   *  let a throw here reach the retry loop. `box` is t-2081's bounded diagnostic: a squashed,
   *  truncated copy of the input box, every `BOX_SAMPLE_EVERY` rounds only, so the next long
   *  episode says what was actually on the prompt instead of leaving it to be inferred. */
  onRound?: (info: { round: number; enters: number; skippedReason?: string; box?: string; boxEmpty?: boolean }) => void;
}

/** t-2081: how often a retry round attaches a copy of the input box to its log line. Every
 *  round would be 3,500 lines of screen text on our own floor's history alone; never would
 *  leave the next episode as undiagnosable as the last one. The first round always samples, so
 *  even a short episode says something. */
export const BOX_SAMPLE_EVERY = 10;
/** Bounded so a wrapped box can never put a screenful into log.jsonl. */
export const BOX_SAMPLE_CHARS = 120;

/** t-2081: a collapsed-paste placeholder, which shows that a box is NOT showing its text. */
export const PASTED_PLACEHOLDER = /^\s*\[Pasted text/;

export type RetryUnsubmittedOutcome = 'submitted' | 'empty' | 'write-failed';
export interface RetryUnsubmittedResult {
  outcome: RetryUnsubmittedOutcome;
  /** How many Enter-only resends this call actually sent. */
  attempts: number;
  /** 'write-failed': the write's own error (e.g. 'no pty: <id>' for a removed session). */
  error?: string;
}

export async function retryUnsubmittedEnter(
  io: RetryUnsubmittedIO,
  typedText: string,
  opts: { backoffMs?: readonly number[]; marker?: string } = {}
): Promise<RetryUnsubmittedResult> {
  const schedule = opts.backoffMs ?? UNSUBMITTED_RETRY_BACKOFF_MS;
  // t-2081: `draftTail` is the last 16 non-whitespace characters, and for the one delivery this
  // loop actually runs on — the inbox nudge — those 16 characters are a CONSTANT. Every nudge
  // ever typed to any agent ends '…only message god if you genuinely need a decision.', so the
  // tail is 'lyneedadecision.' for all of them. A caller that knows which part of its text is
  // unique to THIS delivery says so here (the nudge's own message ids, which are already in the
  // text), and the match is made on that instead.
  // The marker MUST be text we actually typed, or the match would look for something that can
  // never be on the screen and every round would report 'empty' — releasing holds instantly
  // instead of never. Unverifiable marker, no marker.
  const squashedText = typedText.replace(/\s+/g, '');
  const squashedMarker = opts.marker ? opts.marker.replace(/\s+/g, '') : '';
  // The WHOLE marker, not its last N characters. Taking the end of it would reintroduce the
  // exact failure this card is about — `draftTail` is weak precisely because a suffix is shared
  // — and a nudge naming several ids can end with the same id as another one. Bounded by the
  // caller (`nudgeMarker` caps the id list) rather than by a slice here, so what is matched is
  // the whole distinguishing string.
  const tail = squashedMarker && squashedText.includes(squashedMarker)
    ? squashedMarker
    : draftTail(typedText);
  const must = async (data: string): Promise<void> => {
    const r = await io.write(data);
    if (!r?.ok) throw new Error(r?.error ?? 'pty write failed');
  };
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
  // Fails open toward "still ours" when the screen cannot be read — the same direction
  // `blockedBy` already fails in for the same reason (no evidence is not evidence of either).
  const stillOurs = async (): Promise<boolean> => {
    if (!tail) return true;
    // t-2081: the INPUT BOX first, when the caller can read one. The 40-line screen cannot tell
    // our live draft from the TRANSCRIPT ECHO of an earlier delivery that already submitted —
    // measured on our own floor: 53 enter-retry episodes, 3,569 rounds, every one of them an
    // inbox nudge, the longest 24.7 h, and each ending only when unrelated output finally
    // scrolled the echo away. The box asks the question we actually mean.
    // ANY READABLE box without our draft in it is decisive — not just an empty one (Jim's P3:
    // the note used to say "empty", which understated what the code does and what the
    // someone-else's-text test already asserted). An empty box and a box holding a stranger's
    // command both mean the same thing: nothing of ours is on the prompt, so there is nothing
    // left to submit and the hold must end. An unreadable box proves nothing and falls through
    // to the screen test, which fails open toward "still ours".
    if (io.promptBlock) {
      const box = await readBox();
      if (box !== null) return box.replace(/\s+/g, '').includes(tail);
    }
    if (!io.screen) return true;
    // The screen cannot separate our live draft from an ECHO of the same text, and t-2081 tried
    // to make it: main counted the marker before typing and the retry held while there was more
    // of it than before. Kelly's K1 killed that idea for good — the count is taken before
    // typing but the retry's first look comes after all of typeAndSubmit, so an echo leaving the
    // tail inside that window is never subtracted and an unsent draft gets released. Capping the
    // baseline fixes the release and makes the whole mechanism inert (it then holds whenever any
    // copy is visible, which is this line), and a reference read that throws skips the cap and
    // brings the release back. Jim and Kelly both voted to delete it rather than carry it.
    // So main holds while the ANCHORED marker is anywhere on screen. The id list separates one
    // nudge from another, which is the bug this card was opened for; a re-nudge of the SAME ids
    // holds until the old echo scrolls out, which is the cheap direction and is declared.
    try { return !draftConsumedByScreen(await io.screen(), tail); } catch { return true; }
  };
  // t-2081 (Jim's P3): a TUI that collapses a pasted block shows a PLACEHOLDER, not our text —
  // Claude Code renders a bracketed paste as "[Pasted text #1 +N lines]", and every nudge is
  // sent as a bracketed paste. Read literally, such a box holds no marker and would end the
  // hold while our draft is still sitting on the prompt, unsent: the one failure this card
  // exists to prevent, reintroduced by the fix for it. It is not evidence of an empty prompt,
  // so it counts as UNREADABLE and falls through to the screen test, which fails toward "still
  // ours" — pressing Enter at a prompt that really does still hold our text is the cheap
  // mistake; releasing a message that was never sent is the expensive one.
  const readBox = async (): Promise<string | null> => {
    const box = await readPromptBlock(io);
    return box !== null && PASTED_PLACEHOLDER.test(box) ? null : box;
  };
  const report = async (round: number, enters: number, skippedReason?: string, always = false): Promise<void> => {
    // t-2081 item 3: a bounded, squashed sample of the box, every BOX_SAMPLE_EVERY rounds. The
    // last episode could not be diagnosed because the retry logged only a counter.
    let sample: { box?: string; boxEmpty?: boolean } = {};
    if (io.promptBlock && (always || round === 1 || round % BOX_SAMPLE_EVERY === 0)) {
      // The RAW read on purpose, not `readBox`: a placeholder box is unreadable as EVIDENCE but
      // it is precisely what the next investigator needs to see in the log. The diagnostic
      // reports what is on the prompt; only the decision above treats it as no answer.
      const box = await readPromptBlock(io);
      if (box !== null) {
        const squashed = box.replace(/\s+/g, ' ').trim();
        sample = { box: squashed.slice(0, BOX_SAMPLE_CHARS), boxEmpty: squashed === '' };
      }
    }
    try { io.onRound?.({ round, enters, ...(skippedReason ? { skippedReason } : {}), ...sample }); } catch { /* never breaks the retry */ }
  };
  let attempts = 0;
  for (let round = 1; ; round++) {
    const delay = schedule[Math.min(round - 1, schedule.length - 1)];
    await io.sleep(delay);
    if (await io.submitted()) return { outcome: 'submitted', attempts };
    // Checked BEFORE stillOurs: a dialog/menu's own text naturally does not contain our
    // draft either, so checking "is our text still there" first would misread "a dialog is
    // covering it" as "the prompt is empty" and give up — the one case the human was explicit
    // about: wait and try again, never give up just because a dialog is up right now.
    const reason = await blockedBy();
    if (reason) { await report(round, attempts, reason); continue; }
    if (!(await stillOurs())) {
      // t-2081: the round that ENDS the hold is the one the next investigator most needs to
      // see, and it used to return before logging anything. It reports with a box sample
      // regardless of the sampling interval — it happens once per episode, by definition.
      await report(round, attempts, 'the prompt no longer holds our draft', true);
      return { outcome: 'empty', attempts };
    }
    try {
      await must('\r');
    } catch (e) {
      return { outcome: 'write-failed', attempts, error: e instanceof Error ? e.message : String(e) };
    }
    attempts++;
    await report(round, attempts);
    if (await io.submitted()) return { outcome: 'submitted', attempts };
  }
}

export type DeliveryLogKind = 'nudge' | 'deliver' | 'deliver-unsubmitted' | 'deliver-blocked' | 'deliver-failed' | 'god-boot-draft-stuck' | 'delivery-gave-up' | 'deliver-enter-retry';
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
  /** t-858: how many ms the ECHO wait took, and whether it timed out. Present only when the wait
   *  actually ran. `echoMs` at the cap with `echoTimedOut: true` IS the case t-858 exists to decide:
   *  the TUI had not drawn our text within ECHO_WAIT_MS, so the Enter went out blind. Carries no
   *  message content — a duration and a boolean. */
  echoMs?: number;
  echoTimedOut?: boolean;
  /** t-851: the VERB of the slash command occupying the prompt (`/compact`), never its arguments.
   *  Without it a refusal cannot be attributed to the compaction or to the boot `/remote-control`. */
  verb?: string;
  /** t-853 'deliver-blocked' by an interactive menu: the footer that matched (bounded by its own
   *  pattern, no control characters) and whether an input box was drawn after it. Of 176 logged menu
   *  refusals none could be attributed, because "the menu is genuinely open" and "a closed menu's
   *  footer is still the last thing in an append-only tail" write the same event. These two fields
   *  are what separates them. */
  menuFooter?: string;
  inputBoxAfter?: boolean;
  /** t-2081 'deliver-enter-retry': a squashed, BOX_SAMPLE_CHARS-bounded copy of the INPUT BOX,
   *  and whether it was empty. Sampled on round 1, every BOX_SAMPLE_EVERY rounds, and always on
   *  the round that ends the hold. 53 episodes and 3,569 Enters were logged before this existed
   *  and not one of them can say whether the prompt held our text or was already empty — the
   *  retry logged a counter and nothing else. Renderer path only: main's watchdog has no box. */
  box?: string;
  boxEmpty?: boolean;
  /** t-896: how long `awaitDraftConsumed` took, and whether it found positive evidence within
   *  DRAFT_HOLD_TIMEOUT_MS. Present only when a bounded hold's poll actually ran (an 'unverified'
   *  outcome with no stronger, hook-based evidence) — logged for ORDINARY messages too, not just
   *  slash, so phase A2 can measure whether the first-Enter-loss theory holds across engines. */
  draftConsumedMs?: number;
  draftConsumed?: boolean;
  /** t-2138: the engine (Codex/Kimi) recorded a turn starting after this delivery's Enter. */
  engineTurnStarted?: boolean;
  /** t-896: what became of a bounded hold — 'consumed' (positive evidence arrived) or
   *  'released' (the timeout won; the item is still acknowledged so the queue is not stalled
   *  forever, but this MUST be read as "unconfirmed", never as a real submit). Absent for an
   *  ordinary delivery that never needed a hold at all. Deliberately its own field rather than
   *  a new `outcome` value: `outcome` stays exactly what `typeAndSubmit` returned (still
   *  'unverified' here), and this field says what the LATER, separate hold decided — so a
   *  reader can never mistake a released hold for a verified submit by only checking `outcome`. */
  holdResolution?: 'consumed' | 'released';
  /** t-951: on a `late` acknowledgement, what settled the draft — only 'hook' is a confirmed
   *  delivery ('screen' / 'consumed' / 'released' prove only that the box changed). */
  lateVia?: 'hook' | 'screen' | 'consumed' | 'released';
}

const LATE_VIA: ReadonlySet<string> = new Set(['hook', 'screen', 'consumed', 'released']);

const KINDS: ReadonlySet<string> = new Set(['nudge', 'deliver', 'deliver-unsubmitted', 'deliver-blocked', 'deliver-failed', 'god-boot-draft-stuck', 'delivery-gave-up', 'deliver-enter-retry']);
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
  // t-2021: widened from 10 — retryUnsubmittedEnter runs unbounded (every 2 minutes, forever,
  // until a submit or an empty prompt), so a long-stuck agent's count legitimately exceeds the
  // few retries typeAndSubmit's own FAST path ever sends. Still well under the 1e6 pinned reject.
  if (Number.isInteger(r.enters) && (r.enters as number) >= 0 && (r.enters as number) <= 10_000) out.enters = r.enters as number;
  if (Number.isInteger(r.chars) && (r.chars as number) >= 0 && (r.chars as number) <= 1_000_000) out.chars = r.chars as number;
  if (typeof r.messageId === 'string' && SAFE_ID.test(r.messageId)) out.messageId = r.messageId;
  if (Array.isArray(r.ids)) {
    const ids = r.ids.filter((x): x is string => typeof x === 'string' && SAFE_ID.test(x)).slice(0, 20);
    if (ids.length) out.ids = ids;
  }
  if (typeof r.late === 'boolean') out.late = r.late;
  if (typeof r.lateVia === 'string' && LATE_VIA.has(r.lateVia)) out.lateVia = r.lateVia as DeliveryLogEvent['lateVia'];
  // t-858: a duration, bounded well above ECHO_WAIT_MS so a raised cap still logs, and rejected if
  // negative or absurd. The renderer's copy arrives over IPC, so it is validated like every field.
  if (Number.isInteger(r.echoMs) && (r.echoMs as number) >= 0 && (r.echoMs as number) <= 60_000) out.echoMs = r.echoMs as number;
  if (typeof r.echoTimedOut === 'boolean') out.echoTimedOut = r.echoTimedOut;
  if (Number.isInteger(r.attempts) && (r.attempts as number) >= 1 && (r.attempts as number) <= 100) out.attempts = r.attempts as number;
  if (typeof r.dropped === 'boolean') out.dropped = r.dropped;
  if (typeof r.verb === 'string') {
    // Same shape slashVerb produces, re-checked here because this arrives over IPC.
    const verb = r.verb.replace(/[^A-Za-z0-9/_:.-]/g, '').slice(0, 32);
    if (verb.startsWith('/')) out.verb = verb;
  }
  if (typeof r.inputBoxAfter === 'boolean') out.inputBoxAfter = r.inputBoxAfter;
  // t-2081: this validator is an ALLOW-LIST, so a field the renderer adds and main does not name
  // here is dropped in silence — and the renderer is the path every one of god's episodes ran
  // on, so the diagnostic would have been dead exactly where it is needed. Same treatment as
  // menuFooter/reason because it arrives over IPC: control characters out, whitespace squashed,
  // bounded. An EMPTY box is a real answer, so '' is kept rather than dropped as falsy.
  if (typeof r.box === 'string') {
    out.box = r.box.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, BOX_SAMPLE_CHARS);
  }
  if (typeof r.boxEmpty === 'boolean') out.boxEmpty = r.boxEmpty;
  // t-896: same treatment as echoMs/echoTimedOut, for the generic draft-consumed hold.
  if (Number.isInteger(r.draftConsumedMs) && (r.draftConsumedMs as number) >= 0 && (r.draftConsumedMs as number) <= 60_000) {
    out.draftConsumedMs = r.draftConsumedMs as number;
  }
  if (typeof r.draftConsumed === 'boolean') out.draftConsumed = r.draftConsumed;
  if (r.engineTurnStarted === true) out.engineTurnStarted = true; // t-2138
  if (r.holdResolution === 'consumed' || r.holdResolution === 'released') out.holdResolution = r.holdResolution;
  if (typeof r.menuFooter === 'string') {
    // Same treatment as `reason` below, and for the same reason: it arrives over IPC. Bounded well
    // under the pattern's own maximum, so a footer is never truncated in practice.
    const footer = r.menuFooter.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (footer) out.menuFooter = footer;
  }
  if (typeof r.reason === 'string') {
    const reason = r.reason.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (reason) out.reason = reason;
  }
  return out;
}
