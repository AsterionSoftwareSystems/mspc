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

/**
 * t-772 R1/H1 (Ryan): running every step was only half of it. Because each step drops its module
 * reference BEFORE the call that can throw — which is what stops a failed close leaving a live
 * object reachable as the CURRENT layer — a close that failed used to take its handle with it: the
 * next stop had nothing to retry, found no failures, and published `ok`. An unrelated settings save
 * (startTeamLink runs on every config write) therefore erased the only warning while the socket was
 * still open.
 *
 * So a failed step is RETIRED, not forgotten: its closer is kept here, out of the live layer, and
 * retried on every later teardown until one of them succeeds. Until then the failure stands, and a
 * stop that closed nothing cannot report a clean shutdown.
 */
export class LayerTeardown {
  private pending: Array<{ step: string; run: () => void; message: string }> = [];

  /** Retries what is still open, then runs this teardown's own steps. */
  run(steps: TeardownStep[]): TeardownOutcome {
    const failures: TeardownFailure[] = [];
    const stillPending: Array<{ step: string; run: () => void; message: string }> = [];
    // t-772 R2/M6 (Ryan): `if (error)` on a string was a failure-as-success of its own — a step that
    // throws `new Error('')` (or an empty string) produced a falsy message, so the closer was
    // dropped and the stop reported clean. The failure predicate is the null check; the WORDS are a
    // separate concern, and an error with none still gets a line the operator can read.
    for (const retry of this.pending) {
      const error = attempt(retry.step, retry.run, true);
      if (error !== null) { stillPending.push({ ...retry, message: error }); failures.push({ step: retry.step, message: error }); }
      else console.log(`[teamlink] stopping Teams: "${retry.step}" closed on retry.`);
    }
    this.pending = stillPending;
    for (const step of steps) {
      const error = attempt(step.name, step.run, false);
      if (error !== null) {
        this.pending.push({ step: step.name, run: step.run, message: error });
        failures.push({ step: step.name, message: error });
      }
    }
    return { ok: failures.length === 0, failures };
  }

  /** What is still open, for a caller that wants to say so without running a teardown. */
  unresolved(): TeardownFailure[] {
    return this.pending.map(({ step, message }) => ({ step, message }));
  }
}

function attempt(name: string, run: () => void, isRetry: boolean): string | null {
  try {
    run();
    return null;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    // Never empty: a failure with no words is still a failure, and the summary has to say
    // something the operator can act on.
    const message = raw.trim() ? raw : `${name} refused to close without saying why`;
    console.error(`[teamlink] stopping Teams: "${name}"${isRetry ? ' still' : ''} failed; it stays pending and will be retried:`, error);
    return message;
  }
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

/**
 * t-940 — WHICH config changes actually need a new transport.
 *
 * MEASURED BY RYAN, and it is why two machines could not finish pairing: `onConfigWritten` rebuilt
 * the whole layer on EVERY config write. Completing a pairing writes one (that is `grantOnPair`
 * turning the switches on), and it is written from inside the gateway's `onConfirm` — so
 * `stopTeamLink` destroyed the socket before the confirm REPLY was written to it. The peer got a
 * closed connection, or "malformed", and the pair ended 1 paired / 0 paired. A second click
 * recovered, because by then the grant was already on and nothing was written. That is exactly the
 * "emparejar - emparejar - emparejar" the operator reported.
 *
 * The four keys below are the ones `startTeamLink` READS ONCE and builds the transport out of: the
 * switch itself, the port it binds, whether a discovery socket exists at all, and the static peers
 * the announce is unicast to. Everything else Teams owns — `peerComm`, `emergencyStop`,
 * `remoteTaskIn/Out`, the per-peer controls, the migration latch — is read LIVE at the point it
 * decides something (`teamDialingAllowed`, the routing extension's gate, the inbound policy), so a
 * change to one takes effect without any socket moving. A rebuild for those was never buying
 * anything; it was only ever a way to drop a connection someone was talking on.
 *
 * Returned as a string so the caller can keep the last one and compare: two configs that produce
 * the same key produce the same transport, and comparing them is the whole decision.
 */
export function teamTransportShape(teams: {
  enabled?: boolean; port?: number; discovery?: boolean;
  staticPeers?: readonly { host: string; port: number }[];
} | undefined | null): string {
  if (!teams?.enabled) return 'off';
  // Static peers are sorted: the same set in another order is the same transport, and a config
  // rewrite that reorders an array must not cost a live pairing its socket.
  const peers = [...(teams.staticPeers ?? [])]
    .map((p) => `${p.host}:${p.port}`)
    .sort()
    .join(',');
  return JSON.stringify({ port: teams.port ?? null, discovery: teams.discovery === true, peers });
}
