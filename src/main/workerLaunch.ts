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
  // t-2076 K1 (Kelly's review -- a REAL regression the "known limit" comment above had wrongly
  // signed off on as pre-existing): inferAgentProvider(defaultCommand, undefined) reads ANY
  // unrecognized binary ('ccr code', '/opt/w/claude-wrap --model opus') as 'custom' -- and
  // 'custom' !== 'claude' read as a CONFLICT, overriding the wrapper with plain 'claude' the
  // moment god's request named provider:'claude' (an OPTIONAL field per PROTOCOL.md -- an
  // operator whose default is any such wrapper could lose it on the very next spawn). On main,
  // before this whole card, provider never touched defaultCommand at all, so this never
  // happened there. An UNRECOGNIZED default is not evidence of agreement OR conflict -- it is
  // simply unproven either way, so it must not override: only a RECOGNIZED, differing inferred
  // provider (the real Kimi bug: inferred 'claude', explicit 'kimi') is a confirmed conflict.
  // (kimi + an unrecognized wrapper keeps the SAME behavior as main -- a real product question
  // Kelly flagged as its own, separate decision, not this card's regression to fix.)
  const explicitProvider = normalizeAgentProvider(opts.requestProvider);
  const defaultCmd = opts.defaultCommand ?? 'claude';
  const inferredFromDefault = inferAgentProvider(defaultCmd, undefined);
  const providerConflictsWithDefault = !!explicitProvider && inferredFromDefault !== 'custom' && explicitProvider !== inferredFromDefault;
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
