/**
 * How a god-hired worker's spawn request becomes an executable + argv, as a
 * pure function: this exact translation silently killed real workers for days
 * while reporting success, which is what earned it a unit test.
 */
import {
  autoModeExcludedByArgs,
  autoModeFlagForProvider,
  defaultCommandForProvider,
  hasAutoModeStance,
  inferAgentProvider,
  normalizeAgentProvider,
} from '../shared/agentProvider';
import { tokenizeCommand } from '../shared/commandLine';

export interface WorkerLaunch {
  /** The executable name alone — what the PTY layer resolves and spawns. */
  bin: string;
  /** Everything else, in argv form, model flag included when applicable. */
  args: string[];
  /** The full effective command line, for display and floor cards. */
  command: string;
}

export function buildWorkerLaunch(opts: {
  /** `command` from the spawn request — god authors a full command LINE. */
  requestCommand?: unknown;
  requestProvider?: unknown;
  /** Separate `model` field from the request, if any. */
  requestModel?: unknown;
  defaultCommand?: string;
  /** The app's auto (skip-permissions) setting. */
  autoMode: boolean;
}): WorkerLaunch {
  // t-2076: a request can name `provider` without `command` ("let the app pick
  // the binary"). Falling back to the app's config default (`claude`) here
  // ignored that provider entirely — command stayed `claude` while `provider`
  // below still forced Kimi's flags onto it, producing `claude --auto
  // --agent-file …`, which claude's own parser rejects (failed-start ~1.5s,
  // nothing ever ran).
  //
  // t-2076 P2 (Jim's review — a real regression in the first cut of this fix):
  // overriding `defaultCommand` whenever ANY explicit provider was given threw
  // away a CUSTOMIZED default that already agreed with it — `provider:'claude'`
  // with `defaultCommand:'claude --model opus'` became plain `claude`, losing
  // the flags. The override is only correct when the provider genuinely
  // CONFLICTS with what `defaultCommand` already represents: ask the same
  // question a request with no provider at all would answer —
  // inferAgentProvider(defaultCommand, undefined), no override — and compare.
  // Agreement (as with the customized claude wrapper above) means trust
  // `defaultCommand` as-is; only a real mismatch (the Kimi bug itself:
  // provider:'kimi', defaultCommand:'claude') is corrected to the provider's
  // own preset.
  //
  // Known limit (Jim's re-check): inferAgentProvider(defaultCommand, undefined)
  // reads ANY unrecognized binary as 'custom', so a RENAMED wrapper
  // ('/opt/w/claude-wrap --model opus', 'ccr code', 'npx @anthropic-ai/claude-code')
  // never agrees with an explicit provider:'claude' and still loses its flags --
  // only a defaultCommand whose OWN first token is a recognized binary name (as
  // in the example above, literally 'claude ...') is protected. Fixing that would
  // mean trusting an unrecognized default's binary over an explicit, recognized
  // provider -- a product rule about which one wins, not a bug this card is
  // about: choosing the PROVIDER is what fixes Kimi, and that choice is what
  // this comment documents.
  const explicitProvider = normalizeAgentProvider(opts.requestProvider);
  const defaultCmd = opts.defaultCommand ?? 'claude';
  const providerConflictsWithDefault = !!explicitProvider && explicitProvider !== inferAgentProvider(defaultCmd, undefined);
  let command =
    typeof opts.requestCommand === 'string' && opts.requestCommand.trim()
      ? opts.requestCommand.trim()
      : providerConflictsWithDefault
        ? defaultCommandForProvider(explicitProvider!, defaultCmd)
        : defaultCmd;
  // Inherit the app's auto (skip-permissions) mode when the request takes no
  // stance of its own: a headless worker has no human to click through tool
  // prompts, so without the flag it stalls at the first ask until the idle
  // reaper kills it. The flag is the PROVIDER'S — a codex worker needs
  // `-a never -s workspace-write`, and claude's --permission-mode
  // would mean nothing to it (an earlier hardcoded-claude version left every
  // non-claude worker stalling; review caught it). An explicit stance in the
  // request still wins: the flag's leading token already present as a TOKEN
  // (not substring — copilot's flag starts with `-s`) means the request chose.
  const provider = inferAgentProvider(command, opts.requestProvider);
  const autoFlag = opts.autoMode ? autoModeFlagForProvider(provider) : '';
  // ...and an explicit stance is not the only way the request can refuse the
  // flag. Some CLIs REJECT the combination outright: `kimi -p … --auto` exits
  // with "Cannot combine --prompt with --auto" (measured 2026-09-06) before the
  // process is anything. This line is where the app — not the author — puts the
  // flag on a command god wrote by hand, so this is where the exclusion has to
  // be honoured; appending it anyway trades an ask-first worker for no worker.
  const excluded = autoModeExcludedByArgs(provider, tokenizeCommand(command));
  if (autoFlag && !hasAutoModeStance(tokenizeCommand(command), provider) && !excluded) {
    command += ` ${autoFlag}`;
  }
  // god authors `command` as a full command LINE ("claude --model … --permission-mode …"),
  // but the PTY layer takes ONE executable name (resolveCommand) plus argv — the
  // unsplit line made node-pty exec a binary literally named like the whole
  // string → ENOENT → the worker died within ~1s of spawning while its request
  // archived as .done (this killed both flag-carrying Ryan spawns on 2026-08-16;
  // only the bare-`claude` one lived). Split with the SAME tokenizer the
  // renderer's spawn flows use, and hand the flags over as argv.
  const tokens = tokenizeCommand(command);
  const bin = tokens[0] || command;
  const flags = tokens.slice(1);
  // A separate `model` field only applies when the command line didn't pick a
  // model itself (spawnAgentCore likewise skips its default-model injection
  // when argv already carries --model).
  const model =
    typeof opts.requestModel === 'string' && opts.requestModel.trim() ? opts.requestModel.trim() : '';
  const args = [...flags, ...(model && !flags.includes('--model') ? ['--model', model] : [])];
  return { bin, args, command };
}
