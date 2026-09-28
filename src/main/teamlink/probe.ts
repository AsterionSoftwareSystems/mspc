/**
 * t-916 TIP 3c — the one network act the sweep and the heartbeat both need.
 *
 * Both answer the same question — "is a Munder gateway listening at host:port right now" — so both
 * go through here rather than each growing its own socket handling.
 *
 * WHAT A SUCCESS MEANS, and the limit is the point: a completed TCP connect says something is
 * listening on that port. It does NOT say it is a Munder peer, and it does not say anything about
 * trust. Ryan's reading of LocalSend (t-917) makes the same distinction — they require a decoded
 * protocol response before believing a host, because "an unrelated open TCP port is insufficient".
 * So `probeReachable` is named for what it measures: reachability of an address, nothing more. A
 * SWEEP result is a candidate that still has to pair; only a peer we already paired with may have
 * its presence refreshed by one, and that is the caller's rule to keep, not this module's.
 *
 * The socket is injected so the schedule, the timeout and the bookkeeping are all testable without
 * opening one. The default is the real `net.connect`.
 */

export interface ProbeTarget { host: string; port: number }

/** Open a connection, or fail. Injected in tests; the default is a real TCP connect. */
export type Connect = (target: ProbeTarget, timeoutMs: number) => Promise<boolean>;

/**
 * A single bounded TCP connect. Resolves true only when the socket actually connected; every
 * other outcome — refused, timed out, unreachable, torn down — resolves false rather than
 * throwing, because a probe failing is ordinary and must never become an unhandled rejection on a
 * timer.
 */
export const tcpConnect: Connect = async (target, timeoutMs) => {
  const net = await import('node:net');
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* already gone */ }
      resolve(ok);
    };
    const socket = net.connect({ host: target.host, port: target.port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
};

/**
 * Probe a list of targets in waves of at most `concurrency`.
 *
 * Every target is attempted: the wave size bounds how many sockets are open at once, never how
 * many are tried. That is the LocalSend divergence Ryan found — stopping once something answers
 * finds *a* peer, and the case this exists for is the second one that a first answer would hide.
 *
 * `onResult` is called per target as each wave settles, so a caller can record presence while the
 * rest of the sweep is still running rather than waiting for all of it.
 */
export async function probeAll(
  targets: readonly ProbeTarget[],
  options: { concurrency: number; timeoutMs: number; connect?: Connect;
    onResult?: (target: ProbeTarget, reachable: boolean) => void;
    signal?: { aborted: boolean } }
): Promise<Map<string, boolean>> {
  const connect = options.connect ?? tcpConnect;
  const results = new Map<string, boolean>();
  const size = Math.max(1, options.concurrency);
  for (let i = 0; i < targets.length; i += size) {
    if (options.signal?.aborted) break;     // a layer going down must not keep dialling
    const wave = targets.slice(i, i + size);
    const settled = await Promise.all(wave.map(async (target) => {
      const ok = await connect(target, options.timeoutMs).catch(() => false);
      return [target, ok] as const;
    }));
    for (const [target, ok] of settled) {
      results.set(`${target.host}:${target.port}`, ok);
      options.onResult?.(target, ok);
    }
  }
  return results;
}
