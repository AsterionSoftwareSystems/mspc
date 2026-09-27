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
  enabled: boolean,
  extension: HiveRouteExtension,
  disabledReason: () => string = () => 'peer communication is off on this machine'
): void {
  host.setRouteExtension(enabled ? extension : ((): { ok: false; reason: string } => ({ ok: false, reason: disabledReason() })));
}

/** Tearing the layer down entirely: core goes back to knowing nothing, hook included. */
export function unregisterTeamRoutingExtension(host: HiveRouteExtensionHost): void {
  host.setRouteExtension(null);
}
