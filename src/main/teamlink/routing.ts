/**
 * C4 owns registration, not message policy or transport. The optional team layer depends on the
 * core seam; core never imports this module. C5+ will supply the durable envelope-routing hook.
 */
import type { HiveRouteExtension } from '../hive';

export interface HiveRouteExtensionHost {
  setRouteExtension(extension: HiveRouteExtension | null): void;
}

/**
 * Register the layer's routing hook.
 *
 * t-916 (folds in t-904) — `enabled` no longer decides whether the hook EXISTS, only what it
 * answers. Measured on a real machine: with the switch off the hook was unregistered, so core fell
 * through to its unknown-recipient path and told the operator the peer did not exist — six times in
 * a row, about a peer that was paired and consenting. The agent on that machine concluded the
 * product could not message another team and stopped trying.
 *
 * Unregistering also cost the thing C4 was protecting: with no hook, core cannot say anything true
 * about a team it deliberately knows nothing about. A hook that is always present and REFUSES WITH
 * A REASON keeps core ignorant of teamlink (it repeats a string, it does not interpret one) while
 * making the refusal legible.
 *
 * `null` is still passed when the whole layer is being torn down — that is a different statement
 * ("there is no layer") from "the layer is here and declines", and the teardown path still uses it.
 */
export function registerTeamRoutingExtension(
  host: HiveRouteExtensionHost,
  enabled: boolean | (() => boolean),
  extension: HiveRouteExtension,
  disabledReason: () => string = () => 'peer communication is off on this machine'
): void {
  // t-940: `enabled` may be a PREDICATE, and index.ts passes one.
  //
  // WHY: it used to be decided once, when the layer was built, which was fine only because every
  // config write rebuilt the layer. t-940 stopped rebuilding for changes that move no socket — a
  // completed pairing writes its grants from inside the gateway's confirm handler, and the rebuild
  // was destroying the socket that still had the reply to write. `peerComm` is one of the switches
  // that pairing turns on, so with no rebuild a once-read boolean would leave the REFUSING stub
  // installed on a machine whose switches had just become true: t-916's failure, reintroduced by
  // the fix for a different one. Asked per route, the two can no longer disagree.
  //
  // A plain boolean still works, and the existing callers (and their tests) pass one: a constant is
  // a predicate that does not change its mind, which is exactly what they mean.
  const permitted = typeof enabled === 'function' ? enabled : () => enabled;
  host.setRouteExtension((args) => (permitted()
    ? extension(args)
    : { ok: false as const, reason: disabledReason() }));
}

/** Tearing the layer down entirely: core goes back to knowing nothing, hook included. */
export function unregisterTeamRoutingExtension(host: HiveRouteExtensionHost): void {
  host.setRouteExtension(null);
}
