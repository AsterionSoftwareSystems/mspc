/**
 * Usage telemetry seam (Lane A #6.6 — Seam 1, the LOCKED contract with Oscar/#7).
 *
 * The circuit breaker (breaker.ts) and the durable cost ledger (hive.ts
 * appendCostLedger) consume usage ONLY through the `UsageProvider` interface —
 * they never read transcripts, never compute tokens, and never recompute `usd`.
 * That keeps a single source of truth for cost and lets the backend swap with
 * zero changes to the consumers:
 *
 *   - PRIMARY (pull): `getAgentUsage(agentId)` — both backends implement it
 *     identically, so consumer code is swap-stable.
 *   - ADDITIVE (push): `onAgentUsage(cb)` — OTel-backend only, a later
 *     zero-rewrite latency upgrade.
 *
 * Two invariants every consumer must honor (Oscar's 7A.1 spike findings):
 *   (i)  Samples are CUMULATIVE snapshots (monotonic running totals). Velocity is
 *        the DIFF of consecutive pulls (Δusd/Δt, Δoutput/Δt) — never treat a
 *        single sample as an increment.
 *   (ii) `model` arrives normalized (base id, any `[1m]` suffix stripped).
 *
 * The provider is the telemetry collector (telemetry.ts), wired in index.ts; its own
 * transcript fallback covers an agent before any live OTel arrives. t-847 removed the
 * interim transcript-backed stub that stood in for it before integration: nothing had
 * constructed it since, and it still read transcripts without the account's config dir.
 */
/** One cumulative usage snapshot for an agent. The identical row that Oscar
 *  emits, Jim (this lane) persists to cost-ledger.jsonl, and Kevin (#4) stores
 *  in the cost_ledger SQLite table — one shape across all three lanes.
 *
 *  🔒 PII-free by construction: the provider's normalize step allowlists only
 *  these fields and strips every identity attribute (user.email, account/uuid,
 *  organization.id, hashed user.id) BEFORE emitting. Persist ONLY this sample;
 *  never a raw OTel record. */
export interface AgentUsageSample {
  agentId: string;
  /** Doubles as the #6.6a --resume key AND the cost accounting/dedup key. */
  sessionId: string | null;
  ts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** Normalized base model id (no `[1m]` suffix), or null if unknown. */
  model: string | null;
  /** Claude-precomputed cost (live path) / transcript-fallback estimate (interim).
   *  Never recomputed by a consumer. */
  usd: number;
  /**
   * t-797: whether `usd` is an accounted cost or a placeholder.
   *
   * The Codex usage path reports `usd: 0` because nothing in the app knows that provider's price —
   * that zero means UNKNOWN, not free, and a consumer cannot tell the two apart from the number.
   * One of them is a claim. Absent means accounted, so every pre-existing producer is unchanged.
   */
  costBasis?: 'none';
}

/** The seam both backends implement. */
export interface UsageProvider {
  /** PRIMARY pull. Returns a cumulative snapshot, or null when unknown. */
  getAgentUsage(agentId: string): AgentUsageSample | null;
  /** ADDITIVE push (OTel backend only). Optional. */
  onAgentUsage?(cb: (sample: AgentUsageSample) => void): () => void;
}

