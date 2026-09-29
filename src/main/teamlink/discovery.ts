/**
 * t-629c Phase 1 — LAN discovery (D4). Every DECISION here is a pure, exported function
 * (self-ignore, spoof detection, offline detection, interface picking, announce build/parse) so
 * it is unit-testable with zero sockets; `Discovery` is a thin class that wires those functions
 * to a real UDP multicast socket. Discovery is emphatically not trust (D4/D5): a discovered
 * candidate can do nothing — it holds no pinned key, so every later envelope check fails closed.
 */

import { createSocket, type Socket as DgramSocket } from 'node:dgram';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

export const MULTICAST_GROUP = '239.255.77.77';
export const DEFAULT_PORT = 53318;
export const ANNOUNCE_INTERVAL_MS = 30_000;
/** 3 missed intervals (D4) — tolerates the measured ~1s WiFi jitter spikes 30x over (A1/A5). */
export const OFFLINE_AFTER_MS = ANNOUNCE_INTERVAL_MS * 3;

export type OsFamily = 'linux' | 'win';

/** The ONLY pre-trust disclosure (D4/F11, tightened by the naming addendum): no team_name, no
 *  host_name, no mspc_version, no capabilities, no role. */
export interface Announce {
  v: 1;
  app: 'mspc-teams';
  team_id: string;
  codename: string;
  os: OsFamily;
  fingerprint: string;
  port: number;
  team_protocol: number;
}

export interface SelfAnnounceFacts {
  team_id: string;
  fingerprint: string;
  team_protocol: number;
}

export function buildAnnounce(self: SelfAnnounceFacts, codename: string, port: number, os: OsFamily): Announce {
  return {
    v: 1,
    app: 'mspc-teams',
    team_id: self.team_id,
    codename,
    os,
    fingerprint: self.fingerprint,
    port,
    team_protocol: self.team_protocol
  };
}

/** Rejects anything that doesn't match the exact pre-trust schema — an extra/wrong-typed field
 *  is treated as malformed, not "extended," since the announce has no version negotiation of
 *  its own (D4: "`v` stays 1 ... no peer ever saw the interim variant"). */
export function parseAnnounce(raw: Buffer | string): Announce | null {
  let obj: unknown;
  try { obj = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')); } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const a = obj as Record<string, unknown>;
  if (a.v !== 1 || a.app !== 'mspc-teams') return null;
  if (typeof a.team_id !== 'string' || !a.team_id) return null;
  if (typeof a.codename !== 'string' || !a.codename) return null;
  if (a.os !== 'linux' && a.os !== 'win') return null;
  if (typeof a.fingerprint !== 'string' || !a.fingerprint) return null;
  if (typeof a.port !== 'number' || typeof a.team_protocol !== 'number') return null;
  return { v: 1, app: 'mspc-teams', team_id: a.team_id, codename: a.codename, os: a.os, fingerprint: a.fingerprint, port: a.port, team_protocol: a.team_protocol };
}

/** Self-ignore by identity (D4), not by address — two NICs on the same box would otherwise see
 *  their own announce as a "new" candidate. */
export function isSelfAnnounce(a: Announce, selfTeamId: string, selfFingerprint: string): boolean {
  return a.team_id === selfTeamId || a.fingerprint === selfFingerprint;
}

export interface KnownAddress { host: string; fingerprint: string; }

/** D4: "a static entry is a where-to-knock hint; identity is always the fingerprint. New IP +
 *  known fingerprint ⇒ update addresses; known address + new fingerprint ⇒ refuse + warn, never
 *  silent re-pair." Pure decision — the caller surfaces the warning (log/UI), never re-pairs. */
export function evaluateAgainstKnownAddress(
  announceHost: string,
  announceFingerprint: string,
  known: readonly KnownAddress[]
): { spoofed: boolean; matchedFingerprint?: string } {
  const hit = known.find((k) => k.host === announceHost);
  if (!hit || hit.fingerprint === announceFingerprint) return { spoofed: false };
  return { spoofed: true, matchedFingerprint: hit.fingerprint };
}

export function isOnline(lastSeenMs: number, now: number, offlineAfterMs = OFFLINE_AFTER_MS): boolean {
  return now - lastSeenMs < offlineAfterMs;
}

/** Every plausible physical LAN interface (A5). Container/VM bridges and tunnel/VPN devices are
 * excluded, but Wi-Fi and Ethernet are both retained: OS enumeration order must not decide which
 * network can discover this team. */
export function listLanInterfaces(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()
): Array<{ name: string; address: string }> {
  const found: Array<{ name: string; address: string }> = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs || /^(docker|virbr|br-|veth|tun|tap|wg|tailscale)/i.test(name)) continue;
    for (const v4 of addrs.filter((a) => a.family === 'IPv4' && !a.internal)) {
      found.push({ name, address: v4.address });
    }
  }
  return found;
}

/** Compatibility helper for existing callers/tests. Discovery itself no longer bets the whole
 * pairing path on this first entry; it joins and announces on every eligible interface below. */
export function pickLanInterface(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()
): { name: string; address: string } | null {
  return listLanInterfaces(ifaces)[0] ?? null;
}

export interface StaticPeer { host: string; port: number; }

export interface DiscoveryDeps {
  selfFacts: () => SelfAnnounceFacts;
  currentCodename: () => string;
  os: OsFamily;
  port?: number;
  onCandidate: (a: Announce, remoteAddress: string) => void;
  onSpoofWarning?: (a: Announce, remoteAddress: string, knownFingerprint: string) => void;
  staticPeers?: readonly StaticPeer[];
  knownAddresses?: readonly KnownAddress[];
}

/** Node answers a close on a socket that is not running with this code; it means the thing we
 *  wanted (no socket bound) is already true. Every other failure leaves one open. */
const alreadyClosed = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING';

/** Thin socket wrapper around the pure functions above. Nothing in this class runs unless
 *  something calls `start()` — the "layer OFF ⇒ zero listeners" contract is enforced by the
 *  caller (index.ts) never constructing/starting this when `teams.enabled` is false, not by
 *  anything in here. */
export class Discovery {
  private socket: DgramSocket | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The live announce closure while the socket is up (t-940's `announceNow`), null when it is not. */
  private announcer: (() => void) | null = null;

  constructor(private deps: DiscoveryDeps) {}

  start(): void {
    if (this.socket) return; // already started; start() is not itself idempotent-by-recreation
    const port = this.deps.port ?? DEFAULT_PORT;
    const ifaces = listLanInterfaces();
    const socket = createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('message', (msg, rinfo) => {
      const a = parseAnnounce(msg);
      if (!a) return;
      const self = this.deps.selfFacts();
      if (isSelfAnnounce(a, self.team_id, self.fingerprint)) return;
      const known = this.deps.knownAddresses ?? [];
      const check = evaluateAgainstKnownAddress(rinfo.address, a.fingerprint, known);
      if (check.spoofed) { this.deps.onSpoofWarning?.(a, rinfo.address, check.matchedFingerprint!); return; }
      this.deps.onCandidate(a, rinfo.address);
    });
    socket.on('error', (e) => console.error('[teamlink] discovery socket error:', e));

    socket.bind(port, () => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastTTL(1);
        if (ifaces.length === 0) socket.addMembership(MULTICAST_GROUP);
        for (const iface of ifaces) {
          try { socket.addMembership(MULTICAST_GROUP, iface.address); }
          catch (e) { console.error('[teamlink] multicast join failed for', iface.name, e); }
        }
      } catch (e) {
        console.error('[teamlink] multicast join failed (discovery still sends to staticPeers):', e);
      }
    });

    const announce = () => {
      const self = this.deps.selfFacts();
      const payload = Buffer.from(JSON.stringify(buildAnnounce(self, this.deps.currentCodename(), port, this.deps.os)));
      if (ifaces.length === 0) {
        try { socket.send(payload, port, MULTICAST_GROUP); } catch { /* multicast unavailable this tick */ }
      } else {
        for (const iface of ifaces) {
          try {
            socket.setMulticastInterface(iface.address);
            socket.send(payload, port, MULTICAST_GROUP);
          } catch { /* this interface is unavailable this tick; keep trying the others */ }
        }
      }
      for (const peer of this.deps.staticPeers ?? []) {
        try { socket.send(payload, peer.port, peer.host); } catch { /* peer unreachable this tick */ }
      }
    };

    this.socket = socket;
    // t-940: the same hello, on demand. "Buscar equipos" is one gesture with two halves — knock on
    // the /24 AND say we are here — because the two failures it exists for are different: a peer
    // this machine cannot hear is found by the sweep, and a peer that cannot hear US is found by
    // an announce that does not wait out the 30 s beat. Kept as the SAME closure the timer drives
    // so a manual hello and a scheduled one can never drift into two different announces.
    this.announcer = announce;
    announce();
    this.timer = setInterval(announce, ANNOUNCE_INTERVAL_MS);
  }

  /** Send one announce right now. False when the layer is not actually up — a caller that reports
   *  "we said hello" must not say it over a socket that was never bound. */
  announceNow(): boolean {
    if (!this.socket || !this.announcer) return false;
    this.announcer();
    return true;
  }

  /** t-772 R1/H1 (Ryan): this used to swallow EVERY close error and null the socket anyway, so the
   *  teardown above it reported a clean stop over a socket that may still be bound — and, having
   *  dropped the handle, nothing could ever close it. A close that fails because the socket was
   *  already closed is genuinely nothing (the announce is over either way); anything else is a
   *  resource that is still open, so it is re-thrown AND the handle is kept, which is what makes a
   *  later stop a real retry rather than a no-op that clears the warning. */
  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    const socket = this.socket;
    if (!socket) return;
    try {
      socket.close();
    } catch (error) {
      if (!alreadyClosed(error)) throw error;
    }
    this.socket = null;
    this.announcer = null;   // t-940: a hello must never be sendable over a socket we just closed
  }
}
