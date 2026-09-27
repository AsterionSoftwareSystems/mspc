/**
 * t-889 (god's A2) — PAIRING BY ADDRESS, WITHOUT DISCOVERY.
 *
 * t-888 measured that main already supports this end to end: `teams:pair` accepts `{host, port}`
 * and handshakes straight over TCP, and the pairing server starts outside the discovery block
 * ("a static-address pairing needs no discovery running at all", gateway wiring in index.ts).
 * The renderer never called it that way, so the one path that survives a network filtering
 * multicast had no way in. These are its decisions, kept pure so they are testable without a
 * socket or a screen:
 *
 *  - what the operator typed becomes a host + port, or a NAMED refusal (never a silent no-op);
 *  - what came back from a failed connection becomes a sentence that says what to try next,
 *    because "it didn't work" is the exact hole this whole card exists to close.
 */

export type PairAddressParse =
  | { ok: true; host: string; port: number }
  | { ok: false; reason: 'host-empty' | 'port-invalid' };

/** Accepts `192.168.1.42`, `machine.local`, the `host:port` shape people paste out of a terminal,
 *  and the bracketed IPv6 forms `[fe80::1%eth0]` / `[fe80::1]:53318` — the port box stays
 *  authoritative only when the host box does not carry one. */
export function parsePairAddress(hostRaw: string, portRaw: string, defaultPort: number): PairAddressParse {
  const typed = hostRaw.trim();
  if (!typed) return { ok: false, reason: 'host-empty' };

  let host = typed;
  let portText = portRaw.trim();

  // t-899 (Jim's third finding, and it was a real hole rather than a nit): `[fe80::1]:53318` is the
  // STANDARD way to write an IPv6 address with a port, and it is the form a person copies out of a
  // terminal or a doc. t-889 claimed to "leave IPv6 alone" but only handled the bare form, so the
  // bracketed one fell into the several-colons branch, went to the resolver whole, and surfaced as
  // an unreachable — a parse error wearing a network error's clothes. Brackets are peeled here, and
  // a zone index (`%eth0`, which link-local addresses NEED) rides along inside the host untouched.
  const closing = typed.startsWith('[') ? typed.indexOf(']') : -1;
  if (closing > 0) {
    host = typed.slice(1, closing).trim();
    const rest = typed.slice(closing + 1).trim();
    if (!host) return { ok: false, reason: 'host-empty' };
    // Anything after `]` must be `:port` and nothing else; a stray tail is a typo, not a port.
    if (rest !== '') {
      if (!rest.startsWith(':')) return { ok: false, reason: 'port-invalid' };
      portText = rest.slice(1).trim();
    }
    const bracketPort = portText === '' ? defaultPort : Number(portText);
    if (!Number.isInteger(bracketPort) || bracketPort < 1 || bracketPort > 65535) {
      return { ok: false, reason: 'port-invalid' };
    }
    return { ok: true, host, port: bracketPort };
  }

  // Only a single colon is a host:port hint; IPv6 literals carry several and are left alone.
  // A LEADING colon still splits, on purpose: `:53318` is a missing host, and saying so beats
  // handing ':53318' to the resolver as if it were a machine name.
  const colon = typed.lastIndexOf(':');
  if (colon >= 0 && typed.indexOf(':') === colon) {
    host = typed.slice(0, colon).trim();
    portText = typed.slice(colon + 1).trim();
    if (!host) return { ok: false, reason: 'host-empty' };
  }

  const port = portText === '' ? defaultPort : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'port-invalid' };
  return { ok: true, host, port };
}

export type PairFailureKind = 'refused' | 'timeout' | 'unreachable' | 'other';

/**
 * Sorts what a failed connection said into the three things a person can actually act on. The
 * codes come from node's `net`/`dns` layer through main's error string, so this reads the code
 * rather than trying to parse a sentence: an unmatched failure stays 'other' and keeps its own
 * text, which is better than a confident wrong hint.
 */
export function pairFailureKind(error: string): PairFailureKind {
  const text = error.toUpperCase();
  if (text.includes('ECONNREFUSED')) return 'refused';
  if (text.includes('ETIMEDOUT') || text.includes('TIMEOUT') || text.includes('ABORT')) return 'timeout';
  if (text.includes('EHOSTUNREACH') || text.includes('ENETUNREACH') || text.includes('ENOTFOUND')
    || text.includes('EAI_AGAIN')) return 'unreachable';
  return 'other';
}

/** The sentence each failure gets. Kept here rather than in JSX so it is a tested mapping and not
 *  a ternary nobody can reach: sending a refusal to the timeout copy would point the operator at
 *  their firewall when the real answer is that Teams is off on the other machine. `other` keeps
 *  the raw error, which is the honest thing to show when we do not recognise it. */
export function pairAddressErrorKey(kind: PairFailureKind): string {
  switch (kind) {
    case 'refused': return 'teams.pairAddressRefused';
    case 'timeout': return 'teams.pairAddressTimeout';
    case 'unreachable': return 'teams.pairAddressUnreachable';
    default: return 'teams.pairAddressFailed';
  }
}
