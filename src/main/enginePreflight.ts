/**
 * t-2016: engine CLI preflight + visible start failure (BUG 1 of the
 * Steady Monitor report, 2026-10-08).
 *
 * Split out of index.ts deliberately: like cliInstall.ts it imports NOTHING from
 * electron, so the message plan, the degraded-card text, and the dead-PTY output
 * trimming are all testable without booting an app.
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

/** Login commands we can state with certainty (Steady Monitor's manual-fix list for
 *  claude, the Kimi device-code flow from the same report; `codex login` is the
 *  documented OpenAI Codex CLI command). Anything else gets the honest generic
 *  instruction rather than an invented flag. */
const KNOWN_LOGIN: Partial<Record<AgentProvider, string>> = {
  claude: 'claude /login',
  kimi: 'kimi login',
  codex: 'codex login'
};

/** npm 11 runs package postinstall scripts only with --allow-scripts; without the
 *  flag it blocks @anthropic-ai/claude-code's, and the binary never lands (Steady
 *  Monitor BUG 1's "manual fix" note). The flag is spelled out IN the claude step. */
export const CLAUDE_NPM_NOTE = '(npm 11 needs --allow-scripts or it blocks the claude-code postinstall)';

/** Decide WHAT to tell the user to do when the configured engine CLI is missing.
 *  Pure plan: the caller turns it into card text (missingCliCard) or anything else.
 *  nodeUsable only picks which prerequisites are listed — nothing is executed. */
export function planMissingCliMessage(input: CliMissingInput): CliMissingPlan {
  const info = installInfoForProvider(input.provider, input.platform);
  const login = KNOWN_LOGIN[input.provider] ?? `start "${input.bin}" and complete the sign-in it shows`;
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

/** Strip ANSI escape sequences from raw PTY output: CSI (colors, cursor moves,
 *  erase), OSC hyperlinks/titles (BEL- or ST-terminated), and the remaining C0
 *  controls except the whitespace we keep (\n, \t). PTYs merge stderr into the
 *  same stream, so this is the closest thing to "the last stderr lines" there is. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** The last maxLines non-empty lines of a dead PTY's merged output, ANSI-stripped,
 *  for the failed-start card. Empty/whitespace-only input → '' (the caller then
 *  omits the section rather than printing a dangling header). */
export function lastOutputLines(text: string, maxLines: number): string {
  if (maxLines <= 0) return '';
  const lines = stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const keep: string[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().length === 0) continue;
    keep.push(line);
    if (keep.length > maxLines) keep.shift();
  }
  return keep.join('\n');
}
