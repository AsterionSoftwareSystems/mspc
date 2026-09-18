/**
 * C4 owns registration, not message policy or transport. The optional team layer depends on the
 * core seam; core never imports this module. C5+ will supply the durable envelope-routing hook.
 */
import type { HiveRouteExtension } from '../hive';

export interface HiveRouteExtensionHost {
  setRouteExtension(extension: HiveRouteExtension | null): void;
}

/** Register only while the operator-owned layer toggle is enabled; OFF always unregisters. */
export function registerTeamRoutingExtension(
  host: HiveRouteExtensionHost,
  enabled: boolean,
  extension: HiveRouteExtension
): void {
  host.setRouteExtension(enabled ? extension : null);
}
