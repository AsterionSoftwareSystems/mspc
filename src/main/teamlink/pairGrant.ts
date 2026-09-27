/**
 * t-916 — pairing IS the permission.
 *
 * WHY, measured: on the shipped build two machines paired successfully and then could not exchange
 * anything, because `peerComm` (and friends) default to false and nothing in the pairing flow says
 * so. The operator saw six messages answered "discarded, no destination inbox", and the agent on
 * that machine concluded the product could not message another team and stopped trying. Pairing is
 * already a deliberate, two-sided, human gesture — a second, invisible gesture that silently
 * cancels the first is not a safety feature, it is a trap.
 *
 * So the grants below are applied when a pairing completes, and once on upgrade for teams that are
 * ALREADY paired. The switches remain, as opt-OUT.
 *
 * THE GRANTS ARE DATA ON PURPOSE. Turning on "exchange status and findings" is not the same size of
 * decision as turning on "accept work from that machine", and an operator's default should not
 * quietly become the larger one. Keeping the list here, named and separable, means narrowing it is
 * a one-line change with a test that already covers the shape, rather than an archaeology exercise
 * through the pairing flow.
 */

/** The machine-wide switches a completed pairing turns on. */
export interface PairGrantConfig {
  peerComm?: boolean;
  remoteTaskOut?: boolean;
  remoteTaskIn?: boolean;
  emergencyStop?: boolean;
}

export interface PairGrantPatch {
  /** Machine-wide switches to write. Empty when nothing needs changing. */
  config: Partial<PairGrantConfig>;
  /** True when this peer's `orchestrationConsent` should be granted. */
  peerConsent: boolean;
  /** The switches this grant actually changed, for the one-time notice. */
  granted: string[];
}

/**
 * What a completed pairing grants.
 *
 * `emergencyStop` is NEVER touched: it is the operator saying "stop everything", and a pairing is
 * not an argument against that. Turning it off here would let a routine gesture undo the one switch
 * that exists to override every other.
 */
export function grantOnPair(current: PairGrantConfig | undefined, peerHasConsent: boolean): PairGrantPatch {
  const config: Partial<PairGrantConfig> = {};
  const granted: string[] = [];
  for (const key of ['peerComm', 'remoteTaskOut', 'remoteTaskIn'] as const) {
    if (current?.[key] !== true) { config[key] = true; granted.push(key); }
  }
  const peerConsent = !peerHasConsent;
  if (peerConsent) granted.push('orchestrationConsent');
  return { config, peerConsent, granted };
}

/**
 * The upgrade case: teams that paired under the old rules and have been unable to talk ever since.
 *
 * Runs ONCE — the caller records that it has, and `alreadyMigrated` says so. Without that latch a
 * deliberate opt-out would be undone on every launch, which would turn "pairing is permission" into
 * "the operator's choice does not stick": the same disrespect as the original trap, pointed the
 * other way.
 */
export function grantOnUpgrade(args: {
  current: PairGrantConfig | undefined;
  pairedPeerIds: readonly string[];
  peersWithoutConsent: readonly string[];
  alreadyMigrated: boolean;
}): { config: Partial<PairGrantConfig>; peers: string[]; granted: string[]; notify: boolean } {
  if (args.alreadyMigrated || args.pairedPeerIds.length === 0) {
    return { config: {}, peers: [], granted: [], notify: false };
  }
  const patch = grantOnPair(args.current, true);
  const peers = [...args.peersWithoutConsent];
  const granted = [...patch.granted, ...(peers.length ? ['orchestrationConsent'] : [])];
  return { config: patch.config, peers, granted, notify: granted.length > 0 };
}
