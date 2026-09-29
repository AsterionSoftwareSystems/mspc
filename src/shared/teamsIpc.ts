/**
 * t-651 — the LAN Teams IPC contract (D12), shared between main and renderer.
 *
 * These views are deliberately NOT the internal main-process shapes (PendingPairing,
 * PairingConfirmRecord, TeamRecord): a candidate/pending row crosses the IPC boundary carrying
 * only what is safe to render BEFORE a Trust/Confirm click (D3/D4/F11's naming addendum — the
 * codename, OS family and fingerprint are the pre-trust announce's own fields, nothing more).
 *
 * `TeamPendingView.hasPeerRecord` is the structural half of that guarantee: even once a peer's
 * signed disclosure has arrived (they may have clicked Confirm before this operator did — order
 * never matters, pairing.ts), this view carries only a boolean, never the disclosed
 * team_name/host_name/mspc_version/capabilities/role fields themselves. Those fields only ever
 * reach the renderer inside `TeamPeerView`, i.e. after `finalizeTrust` has actually run — there
 * is no field on this file's pending-row type a renderer component could even read to leak one
 * early, because the type does not have it.
 */

export type TeamOsFamily = 'linux' | 'win';
export type TeamRole = 'normal' | 'orchestrator';

export interface TeamCapabilityAgentView {
  agent_label: string;
  skills: string[];
  provider: string;
  plan_tier: string;
  account_slot: string;
  accepting: boolean;
}

export interface TeamQuotaView {
  kind: 'measured' | 'unavailable';
  five_hour_used_pct?: number;
  weekly_used_pct?: number;
  resets_at?: number;
}

export interface TeamCapabilityAccountView {
  account_slot: string;
  provider: string;
  plan_tier: string;
  quota: TeamQuotaView;
}

export interface TeamStatusView {
  snapshot_seq: number;
  measured_at: number;
  inventory: { agents: TeamCapabilityAgentView[]; accounts: TeamCapabilityAccountView[] };
  resources?: { ram_free_pct?: number; disk_free_pct?: number; cpu_used_pct?: number };
  projects: Array<{ project_id: string; advertised_head?: string }>;
  freshness: 'fresh' | 'stale' | 'unknown';
  received_age_ms?: number;
}

export interface TeamSelfView {
  team_id: string;
  codename: string;
  team_name?: string;
  fingerprint: string;
  host_name: string;
}

/** A discovered, unpaired team (D4). Exactly the pre-trust announce's own fields. */
export interface TeamCandidateView {
  team_id: string;
  codename: string;
  os: TeamOsFamily;
  fingerprint: string;
}

/** An in-flight pairing attempt (D5's both-screens ritual). */
export interface TeamPendingView {
  team_id: string;
  fingerprint: string;
  codename?: string;
  os?: TeamOsFamily;
  confirmedByMe: boolean;
  /** True once the peer's signed disclosure has arrived — never the disclosure itself. */
  hasPeerRecord: boolean;
}

/** A trusted, paired team (D3) — the only view that ever carries the post-trust fields. */
export interface TeamPeerView {
  team_id: string;
  team_name?: string;
  codename?: string;
  host_name: string;
  os?: TeamOsFamily;
  fingerprint: string;
  role: TeamRole;
  pairedAt?: number;
  last_seen?: number;
  orchestrationConsent: boolean;
  codeTransferConsent: boolean;
  orchestratorConfirmed: boolean;
  shareCapabilities: boolean;
  shareResources: boolean;
  /** C5 post-trust status. Optional until a new-sequence snapshot arrives in this process. */
  status?: TeamStatusView;
}

/**
 * t-890: the machine-wide switches that decide whether a PAIRED peer can exchange anything at all.
 * They are already in the renderer's config store, but `TeamsSidebarSection` takes no props and
 * has four call sites, so they ride the snapshot the sidebar already reads rather than being
 * threaded through all four. Only the two that BLOCK are published — this is a diagnosis surface,
 * not a mirror of the settings page.
 */
export interface TeamLinkGatesView {
  peerComm: boolean;
  emergencyStop: boolean;
}

/**
 * t-940 — what one press of "Search for teams" actually did.
 *
 * The operator's report is the reason this is a RESULT and not a fire-and-forget: they had no way
 * to make the app look, and no way to know whether it had. So the button answers, and it answers
 * with facts rather than a spinner that ends: how many teams answered a handshake during this run,
 * how many of them were new, and whether the multicast hello went out at all (it cannot, on a
 * machine whose discovery socket is down — and saying "we announced" there would be a lie).
 * Coverage — which interfaces, how much of the subnet — is NOT repeated here: `TeamsSnapshot.sweep`
 * already carries it and the sidebar already renders it (t-923).
 */
export interface TeamsScanResult {
  ok: boolean;
  /** Present only when `ok` is false. The refusal in the operator's words, not a code. */
  error?: string;
  /** Teams that answered and are not already paired, AFTER this scan. */
  candidates?: number;
  /** How many of those were not in the list before this scan started. */
  found?: number;
  /** True when a multicast hello actually left this machine during the scan. */
  announced?: boolean;
  /** True when this press joined a scan that was already running rather than starting one. */
  joined?: boolean;
}

export interface TeamsSnapshot {
  enabled: boolean;
  /** t-772: set when turning Teams OFF did not fully succeed — a socket that refused to close
   *  leaves this machine reachable while the switch says it is not, and the operator is the only
   *  one who can act on that. Absent on every clean stop. */
  stopFailure?: string;
  /** Operator-owned persistent config, mirrored here for the permanent Teams surface. */
  autoRoute?: boolean;
  self?: TeamSelfView;
  candidates?: TeamCandidateView[];
  pending?: TeamPendingView[];
  peers?: TeamPeerView[];
  offload?: TeamOffloadProposalView[];
  convergence?: TeamConvergenceView[];
  /** t-889: what the discovery half of this machine is actually DOING, so an empty candidate list
   *  can say why instead of rendering nothing. `on` is the live socket, not the config flag: a
   *  layer that failed to start must not claim to be listening. */
  discovery?: TeamDiscoveryView;
  /** t-890: absent on an older main, exactly like `discovery`. */
  gates?: TeamLinkGatesView;
  /** t-915: Windows only, and only once netsh has answered. Absent everywhere else. */
  firewall?: TeamFirewallView;
  /** t-923: what the last /24 sweep of this layer could NOT cover. Absent until a sweep has run,
   *  exactly like `firewall` — an older main sends nothing and the sidebar says nothing. */
  sweep?: TeamSweepView;
}

/** t-915 — whether Windows Defender Firewall lets Teams in (UDP announces + TCP pairing on `port`,
 *  Private+Domain). `partial`: only one of UDP/TCP is let in. `blocked`: a Block rule names this exe (it
 *  beats any allow; reported with how to remove it, never deleted by the app). `unknown`: neither
 *  netsh nor PowerShell could be asked; the sidebar says nothing then. `publicNetworks`: the
 *  interfaces Teams announces on that Windows treats as Public, where a Private+Domain rule does not
 *  apply. `repair` is the last elevated attempt that did NOT end in the wanted state, or the one
 *  still running. */
export interface TeamFirewallView {
  status: 'ok' | 'partial' | 'missing' | 'blocked' | 'unknown';
  publicNetworks: string[];
  port: number;
  repair?: 'running' | 'declined' | 'failed' | 'unverified';
}

/** t-889 — diagnosis, never identity: NIC names and the local port are what a person needs to see
 *  to tell "the app picked the wrong network" from "the other machine is silent". No fingerprint,
 *  no team_id, nothing a peer disclosed. */
export interface TeamDiscoveryView {
  on: boolean;
  port: number;
  /** Every interface the announce goes out on, in the order Discovery uses them. Empty means no
   *  eligible LAN interface was found, which is itself the answer. */
  interfaces: Array<{ name: string; address: string }>;
}

/**
 * t-923 — the honest half of the /24 sweep, on screen.
 *
 * `scanPlan` already computes what the sweep cannot promise (a fixed /24 is a DECLARED BOUND, not
 * coverage; interfaces past the cap are not looked at at all) and `runTeamSweep` already writes it
 * to the `team-sweep` log row. The log is not where the person who cannot find their other machine
 * is looking. Without this, an empty candidate list reads as "nobody is there" when the truth may
 * be "we looked at 254 addresses on one interface out of five".
 *
 * DIAGNOSIS IS NOT THE JOB HERE: no host list, no per-interface table, no netmask. Just enough for
 * one sentence that stops the list from over-claiming. Names only — the same NIC names t-889
 * already publishes — and never a peer field.
 */
export interface TeamSweepView {
  /** Interfaces the sweep actually swept, in the order it used them. */
  interfaces: string[];
  /** Eligible interfaces the cap dropped, so "we only looked at three" is visible. */
  skipped: string[];
  /** True when our fixed /24 is not the whole subnet on at least one interface we swept. */
  partial: boolean;
  /** Why it stopped early: a stop switch (`stopped`) or the layer going down (`layer`). */
  interrupted: 'stopped' | 'layer' | null;
}

export interface TeamConvergenceView {
  identity: { peer_team_id: string; correlation_id: string; project_id: string; base_oid: string };
  artifacts: Array<{ transfer_id: string; transfer_digest: string; candidate_oid: string }>;
  verification: { method: string; evidence_refs: string[]; outcome: string; reviewer_label?: string };
  late: boolean; settled: boolean; choice: 'ignore' | 'review' | 'incorporate' | null; received_at: number;
}

export interface TeamOffloadProposalView {
  proposal_id: string; revision: number; digest: string; workflow_id: string; card_id: string;
  destination_team_id: string; objective: string; ceiling: { tokens: number; usd: number; wall_ms: number };
  deadline_at: number | null; mode: 'manual' | 'auto'; reason: string;
  state: 'proposed' | 'approved' | 'queued' | 'accepted' | 'running' | 'overdue' | 'deadline-uncertain' | 'rejected' | 'cancelled' | 'completed' | 'abandoned';
  cancellation_requested: boolean;
}

export interface TeamOffloadDecision { proposal_id: string; revision: number; digest: string }

/**
 * t-798 — what the operator fills in to offload a card. The card itself carries a title and
 * notes and nothing else; tools, boundaries, criteria and evidence are the operator's words,
 * deliberately not invented from the card (an invented description classifies as self-contained
 * and sends a machine off to do something nobody specified).
 */
export interface TeamOffloadDescription {
  objective: string; output: string; tools: string[]; boundaries: string[];
  acceptance_criteria: string[]; expected_evidence: string[];
}

/**
 * `has_human_qa` is sent for completeness but is NOT trusted: main OR-s it with the ledger's own
 * answer, so a card with an unanswered human ask cannot be offloaded by a renderer that says false.
 */
export interface TeamOffloadFacts {
  has_credentials: boolean; has_human_qa: boolean; requires_local_paths: boolean;
  is_release_cut: boolean; result_verifiable: boolean;
}

export interface TeamOffloadRequest {
  card_id: string; destination_team_id: string; repo_path: string;
  description: TeamOffloadDescription; required_capabilities: string[];
  remote_budget_ceiling: { tokens: number; usd: number; wall_ms: number };
  deadline_ms: number; facts: TeamOffloadFacts;
}

export type TeamOffloadProposeResult =
  | { ok: true; proposal_id: string; revision: number; digest: string }
  | { ok: false; error: string };

export interface TeamPeerControls {
  team_id: string;
  orchestrationConsent: boolean;
  codeTransferConsent: boolean;
  shareCapabilities: boolean;
  shareResources: boolean;
}

export type TeamsActionResult = { ok: true } | { ok: false; error: string };

/** t-800a: the local review ritual (C7). `diff` is UNTRUSTED remote text carrying its own banner —
 *  rendered verbatim as text, never as markup, and never trusted as a verdict. */
export interface TeamReviewView {
  correlation_id: string;
  transfer_id: string;
  candidate_oid: string;
  project_id: string;
  peer_team_id: string;
  diff: string;
}
export type TeamReviewOpenResult = { ok: true; review: TeamReviewView } | { ok: false; error: string };
export type TeamReviewRunResult = { ok: true; stdout: string; stderr: string } | { ok: false; error: string };
/** t-800b: where the reviewed work landed, or why it did not. `verified` says the isolated run DID
 *  pass even though the branch was not created — the two are different facts and the operator needs
 *  both. */
export type TeamIncorporateResult =
  | { ok: true; repo: string; branch: string; oid: string; alreadyLanded: boolean }
  | { ok: false; error: string; verified?: boolean };
/** The operator's explicit approval: the command line they chose, and the candidate oid they were
 *  shown and are confirming. Both are required; neither has a default. */
export interface TeamReviewApproval {
  correlation_id: string;
  transfer_id: string;
  argv: string[];
  timeout_ms: number;
  confirm_candidate_oid: string;
}
export type TeamArtifactSendResult = { ok: true; transfer_id: string } | { ok: false; error: string };
export type TeamPairTarget = { team_id: string; fingerprint: string } | { host: string; port: number };
