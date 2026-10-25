/**
 * t-2016: engine CLI preflight + visible start failure (BUG 1 of the
 * Steady Monitor report, 2026-10-08).
 *
 * Split out of index.ts deliberately: like cliInstall.ts it imports NOTHING from
 * electron, so the message plan, the degraded-card text, and the dead-PTY output
 * trimming are all testable without booting an app.
 *
 * Shared with t-2017 on purpose (god's N4): the login text and the ANSI stripping
 * come from loginRequired.ts (vendored byte-identical from dwight/675-path
 * 6453f358, so an add/add merge at integration is byte-trivial), so both cards
 * emit the SAME strings from a single source.
 *
 * Boundaries (card): detection and messages only — nothing here installs,
 * respawns, or probes auth state. The preflight detects a MISSING engine CLI
 * before spawnAgentCore commits to a spawn (the installer rung may be 'manual',
 * i.e. a hint in a terminal the user never opens, and the noAutoInstall relaunch
 * after a failed install used to die silently). The start-failure side turns the
 * raw merged-output tail of a dead PTY into the "last lines" the card shows.
 */
import type { AgentProvider } from '../shared/agentProvider';
import { installInfoForProvider } from '../shared/agentProvider';
import { loginCommandFor, stripAnsi } from './loginRequired';

export { stripAnsi };

/** npm 11 runs package postinstall scripts only with --allow-scripts; without the
 *  flag it blocks @anthropic-ai/claude-code's, and the binary never lands (Steady
 *  Monitor BUG 1's "manual fix" note). The flag is spelled out IN the claude step. */
export const CLAUDE_NPM_NOTE = '(npm 11 needs --allow-scripts or it blocks the claude-code postinstall)';

export interface CliMissingInput {
  /** The bare binary the spawn would run ('claude', 'kimi', …). */
  bin: string;
  /** Provider the binary was inferred as (drives install + login text). */
  provider: AgentProvider;
  /** Target platform ('win32' | 'darwin' | 'linux' | …) — a parameter so tests reach every branch. */
  platform: string;
  /** npm present AND backed by a Node new enough to install a CLI (same probe as the installer ladder). */
  nodeUsable: boolean;
}

export interface CliMissingPlan {
  bin: string;
  /** Provider label, for the card header. */
  label: string;
  /** Ordered, human-readable install steps (command lines verbatim, English like the installer banner). */
  steps: string[];
  /** The login command to run once the CLI is installed. */
  login: string;
  docsUrl?: string;
  /** True when neither an npm nor a native installer is known: the user must install by hand. */
  manualOnly: boolean;
}

/** Only these bins get a concrete login command — the three the Steady Monitor
 *  report verified and t-2017's own badge watches. t-2017's loginCommandFor would
 *  invent a `<bin> login` subcommand for every other CLI (`opencode auth login` is
 *  the real one, e.g.), so the rest get the honest generic line (Kelly, delta review). */
const KNOWN_LOGIN_BINS: readonly string[] = ['claude', 'kimi', 'codex'];

/** Decide WHAT to tell the user to do when the configured engine CLI is missing.
 *  Pure plan: the caller turns it into card text (missingCliCard) or anything else.
 *  nodeUsable only picks which prerequisites are listed — nothing is executed.
 *  The login line comes from t-2017's loginCommandFor for the known three, so both
 *  cards name the same sign-in command for those. */
export function planMissingCliMessage(input: CliMissingInput): CliMissingPlan {
  const info = installInfoForProvider(input.provider, input.platform);
  const login = KNOWN_LOGIN_BINS.includes(input.bin)
    ? loginCommandFor(input.bin)
    : `start "${input.bin}" and complete the sign-in it shows`;
  const steps: string[] = [];
  if (info.command) {
    if (!input.nodeUsable) {
      steps.push('1. Install Node.js LTS (nodejs.org) — it includes npm, which the CLI installer below needs.');
    }
    const command = input.provider === 'claude' ? `${info.command} --allow-scripts` : info.command;
    const note = input.provider === 'claude' ? ` ${CLAUDE_NPM_NOTE}` : '';
    steps.push(`${input.nodeUsable ? '1' : '2'}. ${command}${note}`);
  }
  if (info.nativeCommand) {
    steps.push(`${steps.length + 1}. Self-contained installer (no Node needed): ${info.nativeCommand}`);
  }
  const manualOnly = !info.command && !info.nativeCommand;
  if (manualOnly) {
    steps.push('1. Install the CLI by whatever method its docs recommend, then restart the agent.');
  }
  return {
    bin: input.bin,
    label: info.label,
    steps,
    login,
    docsUrl: info.docsUrl,
    manualOnly
  };
}

/** Flatten a plan into the multi-line text of a degraded card. The frame sentences
 *  are localized through the injected t() (mainT); the step lines stay English,
 *  same policy as the installer banner (commands are not translated). */
export function missingCliCard(
  t: (key: string, vars?: Record<string, string | number>) => string,
  plan: CliMissingPlan
): string {
  const lines = [t('mainUi.engineCliMissingHeader', { cli: plan.bin, label: plan.label })];
  lines.push(...plan.steps);
  lines.push(t('mainUi.engineCliMissingLogin', { command: plan.login }));
  if (plan.docsUrl) lines.push(`Docs: ${plan.docsUrl}`);
  return lines.join('\n');
}

/** t-2029: the CLI resolves to something on disk (a POSIX shim), so this is NOT
 *  missingCliCard's case — the auto-install path must not run (it would just reproduce the
 *  EBUSY that left the shim half-installed in the first place). */
export interface CliBrokenShimInput {
  /** The bare binary the spawn would run ('claude', …). */
  bin: string;
  provider: AgentProvider;
  platform: string;
  /** The extensionless shim path winPath.ts found (`…\npm\claude`, e.g.). */
  shimPath: string;
  /** Whether npm's own leftover temp file confirms an interrupted update. */
  halfUpdate: boolean;
}

export interface CliBrokenShimPlan {
  bin: string;
  label: string;
  shimPath: string;
  halfUpdate: boolean;
  /** Ordered, human-readable reinstall steps — command lines verbatim, same policy as
   *  planMissingCliMessage's `steps` (never translated). Kelly (t-2029 gate review, F1):
   *  this MUST use the same command -> nativeCommand -> manual-sentence ladder
   *  planMissingCliMessage uses, not a `reinstall ${bin}` invention — kimi (native-only)
   *  and qwen (neither) have no npm installCommand at all, so that fallback printed a
   *  command that does not exist (the same class of bug as t-2016's invented login
   *  command). */
  steps: string[];
  docsUrl?: string;
}

/** Decide what to tell the user about a broken (half-installed) engine CLI shim. Pure plan,
 *  same split as planMissingCliMessage: this names WHAT happened and the fix; brokenShimCard
 *  turns it into card text. */
export function planBrokenShimMessage(input: CliBrokenShimInput): CliBrokenShimPlan {
  const info = installInfoForProvider(input.provider, input.platform);
  const steps: string[] = [];
  if (info.command) {
    const command = input.provider === 'claude' ? `${info.command} --allow-scripts` : info.command;
    const note = input.provider === 'claude' ? ` ${CLAUDE_NPM_NOTE}` : '';
    steps.push(`${steps.length + 1}. ${command}${note}`);
  }
  if (info.nativeCommand) {
    steps.push(`${steps.length + 1}. Self-contained installer (no Node needed): ${info.nativeCommand}`);
  }
  if (!info.command && !info.nativeCommand) {
    steps.push('1. Reinstall the CLI by whatever method its docs recommend, then respawn the agent.');
  }
  return {
    bin: input.bin,
    label: info.label,
    shimPath: input.shimPath,
    halfUpdate: input.halfUpdate,
    steps,
    docsUrl: info.docsUrl
  };
}

/** Same shape as missingCliCard: localized frame sentences, the fix command stays verbatim
 *  (never translated, same policy as every other installer line in this file). */
export function brokenShimCard(
  t: (key: string, vars?: Record<string, string | number>) => string,
  plan: CliBrokenShimPlan
): string {
  const lines = [t('mainUi.engineCliBrokenHeader', { cli: plan.bin, label: plan.label })];
  lines.push(t(
    plan.halfUpdate ? 'mainUi.engineCliBrokenDetailConfirmed' : 'mainUi.engineCliBrokenDetail',
    { path: plan.shimPath }
  ));
  lines.push(t('mainUi.engineCliBrokenFixHeader', { cli: plan.bin }));
  lines.push(...plan.steps);
  if (plan.docsUrl) lines.push(`Docs: ${plan.docsUrl}`);
  return lines.join('\n');
}

/** t-2036 (god's W1 follow-up, from angela's review): unlike 'git'/'auto', which keep
 *  the existing best-effort "fall back to the shared cwd" posture on any isolation
 *  failure, 'astral' failing (select() rejecting, or allocateWorkspace throwing
 *  afterward) fails the SPAWN closed instead of silently giving up the isolation.
 *  This is that card's text.
 *
 *  t-2062 S9: this used to read "was asked for EXPLICITLY, not defaulted into", which
 *  is false from 0.4.677 — astral IS the default. The card text and the posture both
 *  stand; only that reason is gone, and a reason that no longer holds is not left in
 *  place to be read as one that does. The posture now rests on god's decision A (a
 *  silent fall back to git would BE the Git-default 677 the human ruled out).
 *
 *  t-2042 (Kelly's N1): the generic fix line ("install ASTRAL, or switch mode to
 *  git/auto") is actively WRONG advice for the cwd-isn't-a-repo cause (t-2042's own
 *  N7 fix) — switching mode there would just silently un-isolate onto the shared
 *  cwd, the exact outcome 'astral' failing closed exists to prevent. `cause:
 *  'no-repo'` swaps in the real fix (run the agent against an actual git repo)
 *  instead; every other cause keeps the original generic line. */
export function scmAstralUnavailableCard(
  t: (key: string, vars?: Record<string, string | number>) => string,
  input: { agentId: string; reason: string; cause?: 'no-repo' }
): string {
  return [
    t('mainUi.scmAstralUnavailableHeader', { agent: input.agentId }),
    t('mainUi.scmAstralUnavailableDetail', { reason: input.reason }),
    t(input.cause === 'no-repo' ? 'mainUi.scmAstralUnavailableFixNoRepo' : 'mainUi.scmAstralUnavailableFix')
  ].join('\n');
}

/**
 * t-2062 S9 — the ONE startup banner for "ASTRAL is the default and it cannot run here".
 *
 * Distinct from `scmAstralUnavailableCard` above on purpose. That one is per spawn and per agent,
 * and it was written when `astral` could only be asked for EXPLICITLY. Now that it is the default,
 * the same breakage would open one card per agent for a condition that is neither the agent's
 * fault nor fixable agent by agent — so the floor says it ONCE, names what failed, and gives the
 * two ways out: repair the vendored package, or ask for git.
 *
 * Text only, no electron, so the exact wording is testable (god asked for it in the design note
 * precisely so Jim and Kelly can simulate ASTRAL not loading and read what the human would read).
 */
/**
 * t-2062 S9 (Jim's item 3) — the lock lease is best-effort, and a SAFETY feature that degrades
 * silently is the kind people discover afterwards. A failed arm was only in the log; this is the
 * card that says it once.
 *
 * Deliberately NOT raised at boot. `enableLockLease` refuses a store below schema 2, so on every
 * 676 -> 677 upgrade the first arm fails and then succeeds moments later once MSPC has migrated
 * the store — raising a card there would be a false alarm that clears itself, which is exactly
 * the kind of card the floor learns to ignore. It is raised from the point that knows the FINAL
 * answer, after the migration has had its chance.
 *
 * The text says the work is safe first, because it is: this is a weakened guarantee, not data
 * loss, and a card that reads like data loss gets the wrong reaction.
 */
export function scmAstralLeaseDegradedCard(
  t: (key: string, vars?: Record<string, string | number>) => string,
  input: { reason: string }
): string {
  return [
    t('mainUi.scmAstralLeaseDegradedHeader'),
    t('mainUi.scmAstralLeaseDegradedDetail', { reason: input.reason }),
    t('mainUi.scmAstralLeaseDegradedFix')
  ].join('\n');
}

export function scmAstralDefaultBlockedCard(
  t: (key: string, vars?: Record<string, string | number>) => string,
  input: { reason: string }
): string {
  return [
    t('mainUi.scmAstralDefaultBlockedHeader'),
    t('mainUi.scmAstralDefaultBlockedDetail', { reason: input.reason }),
    t('mainUi.scmAstralDefaultBlockedFix')
  ].join('\n');
}

/** The last maxLines non-empty lines of a dead PTY's merged output, ANSI-stripped,
 *  for the failed-start card. Empty/whitespace-only input → '' (the caller then
 *  omits the section rather than printing a dangling header). Line endings are
 *  normalized and the C0 controls (\x07 bells, \x00 NULs, backspaces) are stripped
 *  here: the shared stripAnsi (t-2017's, kept byte-identical) keeps them, and
 *  neither the card nor log.jsonl should carry them (Kelly, delta review). */
export function lastOutputLines(text: string, maxLines: number): string {
  if (maxLines <= 0) return '';
  const lines = stripAnsi(text)
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .split('\n');
  const keep: string[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().length === 0) continue;
    keep.push(line);
    if (keep.length > maxLines) keep.shift();
  }
  return keep.join('\n');
}
