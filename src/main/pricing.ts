/**
 * Fallback-only model → price table (USD per million tokens).
 *
 * The LIVE telemetry path does NOT use this. Claude Code emits a pre-computed,
 * per-model `cost_usd` on every `api_request` log and a `claude_code.cost.usage`
 * metric (verified by the 7A.1 spike), so the collector (`telemetry.ts`) trusts
 * Claude's own figure. This table exists solely for the OFFLINE transcript
 * reconciler (`transcript.ts`), which runs when telemetry is off and must
 * estimate cost from raw token counts.
 *
 * It supersedes the old hard-coded Sonnet-for-everyone constants that lived in
 * `transcript.ts` (cost bug #1 — Opus undercosted ~5×, Haiku overcosted). Prices
 * are now matched per model family. This is the ONE place per-model pricing
 * lives; both the transcript backend and the collector's fallback import it.
 */

/** USD per million tokens for one model family. */
export interface ModelPrice {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
}

// Anthropic list prices, USD per million tokens. Approximate, fallback-only —
// the live path uses Claude's own per-model cost, so drift here is harmless.
// t-937 (platform.claude.com pricing, read 2026-09-28): OPUS was Opus 4.1's $15/$75 (retired
// 2026-08-05) — every current Opus (4.5..5) lists $5/$25; HAIKU was Haiku 3.5's $0.8/$4 (retired)
// — Haiku 4.5 lists $1/$5. Cache write stays 125% of input.
const OPUS: ModelPrice = { inputPerM: 5, outputPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6.25 };
// t-794: Opus 5.5 (2026-09-22) lists at $4/$20. t-937: its cache read is 5% of input ($0.20), not
// the 10% t-794 estimated — the published figure replaced the estimate.
const OPUS_5_5: ModelPrice = { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 };
// Sonnet 4.x ($3/$15). Sonnet 5 and 5.5 are their own row below.
const SONNET: ModelPrice = { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 };
// t-937: Sonnet 5 ($2/$10 is its standard price since 2026-09-01) and Sonnet 5.5 (2026-09-28).
const SONNET_5: ModelPrice = { inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.2, cacheWritePerM: 2.5 };
const HAIKU: ModelPrice = { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 };
// t-2018: Haiku 5.5 (2026-10-07) lists at $0.10/$0.50 for prompts up to 100k tokens, rising to
// $0.50/$2.50 beyond that — unlike every other 5.x model it does NOT get the full 1M context
// window at flat pricing. This row uses the up-to-100k tier (the common case); ModelPrice has no
// per-length tiering, so a long-prompt call is undercosted here — acceptable for this fallback-only
// estimator (see file header: the live path never uses this table).
const HAIKU_5_5: ModelPrice = { inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125 };
// t-937: Fable had no row and fell through to Sonnet — while Fable 5.1 is the app's own default.
// Both list $10/$50; the cache read differs (5.1: $0.25, 5: $1).
// t-2138: Fable 5.2 / Mythos 5.2 — $8 in, $40 out, cache hits 0.025x ($0.20), 5m writes $10
// (platform.claude.com/docs/en/about-claude/pricing, read 2026-12-05). Mythos 5.x is priced as its Fable twin.
const FABLE_5_2: ModelPrice = { inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.2, cacheWritePerM: 10 };
const FABLE_5_1: ModelPrice = { inputPerM: 10, outputPerM: 50, cacheReadPerM: 0.25, cacheWritePerM: 12.5 };
const FABLE_5: ModelPrice = { inputPerM: 10, outputPerM: 50, cacheReadPerM: 1, cacheWritePerM: 12.5 };

/** When the model id is unknown, assume Sonnet (the historical default). */
const DEFAULT_PRICE: ModelPrice = SONNET;

/**
 * Strip Claude Code's variant suffix so `claude-opus-4-8[1m]` (the form the
 * `token.usage` metric carries) and `claude-opus-4-8` (the base id the
 * `api_request` log carries) resolve to the same family. Case is preserved;
 * matching is done case-insensitively in `priceFor`.
 */
export function normalizeModel(model: string | undefined | null): string {
  return (model ?? '').trim().replace(/\[[^\]]*\]\s*$/, '');
}

/** Resolve a model id to its price row by family, falling back to Sonnet. */
export function priceFor(model: string | undefined | null): ModelPrice {
  const m = normalizeModel(model).toLowerCase();
  // Checked before the generic 'opus' match below: "claude-opus-5-5" contains "opus", so the
  // family-specific price must win or every Opus 5.5 call would be costed at Opus's $15/$75.
  if (m.includes('opus-5-5') || m.includes('opus-5.5')) return OPUS_5_5;
  if (m.includes('opus')) return OPUS;
  // t-937: the same rule for the families below — the specific id before the generic word.
  if (/(fable|mythos)-5[-.]2/.test(m)) return FABLE_5_2;
  if (m.includes('fable-5-1') || m.includes('fable-5.1')) return FABLE_5_1;
  if (m.includes('mythos-5-1') || m.includes('mythos-5.1')) return FABLE_5_1;
  if (m.includes('fable') || m.includes('mythos')) return FABLE_5;
  if (m.includes('haiku-5-5') || m.includes('haiku-5.5')) return HAIKU_5_5;
  if (m.includes('haiku')) return HAIKU;
  if (m.includes('sonnet-5')) return SONNET_5;   // sonnet-5, sonnet-5-5, sonnet-5.5
  if (m.includes('sonnet')) return SONNET;
  return DEFAULT_PRICE;
}

/** Token split used by the cost estimator (matches `AgentUsage` token fields). */
export interface TokenSplit {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Estimate USD cost for a token split using the model's fallback price row.
 * Used only by the transcript reconciler; the live path trusts Claude's cost.
 */
export function estimateCostUsd(model: string | undefined | null, tokens: TokenSplit): number {
  const p = priceFor(model);
  return (
    (tokens.inputTokens / 1_000_000) * p.inputPerM +
    (tokens.outputTokens / 1_000_000) * p.outputPerM +
    (tokens.cacheReadTokens / 1_000_000) * p.cacheReadPerM +
    (tokens.cacheWriteTokens / 1_000_000) * p.cacheWritePerM
  );
}
