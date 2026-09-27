/**
 * t-916 TIP 3 — planning a bounded TCP sweep for peers multicast never reaches.
 *
 * WHY AT ALL: two Windows machines could see a Linux box and pair with it, but never each other.
 * Their announces left (Mint logged them) and never arrived, which points at inbound UDP being
 * dropped while TCP works. A bounded TCP sweep finds exactly the peer multicast cannot.
 *
 * The numbers come from Ryan's reading of LocalSend (t-917) — 50 probes in flight per interface, a
 * 500 ms total timeout per probe, at most three ranked interfaces, known peers first. What follows
 * are the three places we deliberately DIVERGE, each because he found the flaw:
 *
 *  1. WE DO NOT STOP WHEN SOMETHING ANSWERS. LocalSend suppresses further scanning once any
 *     confirmation arrives, which "optimizes finding something, not finding every device" — and
 *     the case we are built for is precisely a second, TCP-only peer that a first answer would
 *     hide. Stopping early would reproduce the bug this card exists to fix.
 *  2. WE NEVER PROBE .0 OR .255. They are the network and broadcast addresses; probing them is
 *     noise at best and looks like a scan at worst.
 *  3. A /24 IS A DECLARED BOUND, NOT COVERAGE. Real netmasks are often wider, and calling a fixed
 *     /24 "the subnet" would quietly promise completeness we do not have. `coversWholeSubnet` says
 *     so per interface, so the UI can be honest instead of reporting an empty result as "nobody
 *     is there".
 *
 * Discovery is NOT authorization: a host that answers becomes a CANDIDATE, exactly as a multicast
 * announce does, and still has to go through pairing. Nothing here grants anything.
 */

export interface ScanInterface {
  name: string;
  /** Our own IPv4 on this interface. */
  address: string;
  /** The interface netmask, when known — used only to say whether a /24 is the whole subnet. */
  netmask?: string;
}

export interface ScanTarget {
  host: string;
  port: number;
  /** A peer we already know at this address, probed first and never dropped from the plan. */
  known: boolean;
  interfaceName: string;
}

export interface ScanPlan {
  targets: ScanTarget[];
  /** Interfaces actually planned, after ranking and the cap. */
  interfaces: string[];
  /** Interfaces dropped by the cap — named, so "we only looked at three" is visible. */
  skipped: string[];
  /** Per interface: does our fixed /24 actually cover its subnet? */
  coversWholeSubnet: Record<string, boolean>;
}

/** Ryan's measured LocalSend bounds (t-917), kept together so a change is one place. */
export const SCAN_CONCURRENCY_PER_INTERFACE = 50;
export const SCAN_PROBE_TIMEOUT_MS = 500;
export const SCAN_MAX_INTERFACES = 3;

const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** `a.b.c` of an IPv4, or null when it is not one we can sweep. */
function prefixOf(address: string): string | null {
  const m = ipv4.exec(address.trim());
  if (!m) return null;
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts.slice(0, 3).join('.');
}

/** True only for a /24 (or narrower); anything wider means our sweep is a subset. */
function isWithinSlash24(netmask: string | undefined): boolean {
  if (!netmask) return false;               // unknown: claim nothing
  const m = ipv4.exec(netmask.trim());
  if (!m) return false;
  const [a, b, c] = m.slice(1, 4).map(Number);
  return a === 255 && b === 255 && c === 255;
}

/**
 * Build the sweep.
 *
 * `knownPeers` are addresses we already have for paired peers: they go first, and they are planned
 * even when they fall outside every interface's /24 — a peer that moved to another subnet is
 * exactly who we most want to re-reach, and dropping it because of our own bound would be the
 * fixed-/24 mistake in another costume.
 */
export function planScan(args: {
  interfaces: readonly ScanInterface[];
  port: number;
  knownPeers?: readonly { host: string; port: number }[];
}): ScanPlan {
  const usable = args.interfaces.filter((i) => prefixOf(i.address) !== null);
  const chosen = usable.slice(0, SCAN_MAX_INTERFACES);
  const skipped = usable.slice(SCAN_MAX_INTERFACES).map((i) => i.name);

  const targets: ScanTarget[] = [];
  const seen = new Set<string>();
  const push = (host: string, port: number, known: boolean, interfaceName: string) => {
    const key = `${host}:${port}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ host, port, known, interfaceName });
  };

  // Known peers first: the cheapest way to re-reach someone is the address they had.
  for (const peer of args.knownPeers ?? []) {
    if (prefixOf(peer.host) === null) continue;
    push(peer.host, peer.port, true, 'known');
  }

  for (const iface of chosen) {
    const prefix = prefixOf(iface.address)!;
    for (let host = 1; host <= 254; host += 1) {      // never .0 or .255
      const addr = `${prefix}.${host}`;
      if (addr === iface.address.trim()) continue;    // never ourselves
      push(addr, args.port, false, iface.name);
    }
  }

  const coversWholeSubnet: Record<string, boolean> = {};
  for (const iface of chosen) coversWholeSubnet[iface.name] = isWithinSlash24(iface.netmask);

  return { targets, interfaces: chosen.map((i) => i.name), skipped, coversWholeSubnet };
}

/**
 * Split a plan into waves of at most `SCAN_CONCURRENCY_PER_INTERFACE`.
 *
 * Waves rather than one flood: 254 simultaneous connects per interface is indistinguishable from a
 * port scan to anything watching, and the point is to find our own peers, not to look like that.
 */
export function scanWaves(targets: readonly ScanTarget[], size = SCAN_CONCURRENCY_PER_INTERFACE): ScanTarget[][] {
  const waves: ScanTarget[][] = [];
  for (let i = 0; i < targets.length; i += size) waves.push(targets.slice(i, i + size));
  return waves;
}
