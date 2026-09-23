/**
 * t-772 — turning Teams OFF. Pure: the teardown of the live layer, with no idea what a socket is.
 *
 * The toggle's promise is blunt — the switch is off, so this machine is off the LAN — and
 * stopTeamLink() used to make it as a bare sequence of `teamDiscovery?.stop(); teamPairingServer
 * ?.close(); …`. One throw anywhere in that line (a socket already closed by the OS, a listener
 * that fails mid-close) skipped every step after it AND left the module references pointing at a
 * layer nobody would stop again: the announce beat kept going, the pairing port kept listening,
 * and the operator was looking at an unchecked box. The throw escaped into the config-write
 * callback, so the rest of that callback's work was lost too.
 *
 * Here every step is attempted, exactly once, whatever the ones before it did, and what failed is
 * reported rather than thrown. Ordering is preserved for the steps that do care (index.ts still
 * bumps the generation before any close, so late continuations from the old layer are already
 * invalid by the time sockets start closing).
 */

export interface TeardownStep {
  /** Named for the operator/log, not for the code: "discovery", "pairing server". */
  name: string;
  run: () => void;
}

export interface TeardownFailure {
  step: string;
  message: string;
}

export interface TeardownOutcome {
  /** True only when every step ran without throwing — i.e. the layer is really down. */
  ok: boolean;
  failures: TeardownFailure[];
}

export function teardownAll(steps: TeardownStep[]): TeardownOutcome {
  const failures: TeardownFailure[] = [];
  for (const step of steps) {
    try {
      step.run();
    } catch (error) {
      // Logged here rather than at the end so the order of the console matches the order things
      // actually failed, even if a later step throws too.
      console.error(`[teamlink] stopping Teams: "${step.name}" failed; continuing with the rest of the teardown:`, error);
      failures.push({ step: step.name, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: failures.length === 0, failures };
}

/** The line the operator sees when the switch said off and something underneath did not obey.
 *  Kept next to the teardown so the wording cannot drift from what it is describing. */
export function teardownFailureSummary(outcome: TeardownOutcome): string | null {
  if (outcome.ok) return null;
  return `Teams did not stop cleanly: ${outcome.failures.map((f) => `${f.step} (${f.message})`).join('; ')}`;
}
