/**
 * t-580: THE token count of one cumulative usage sample — every kind (input,
 * output, cacheRead, cacheCreation), 0 when unknown.
 *
 * One helper, three readers: the circuit breaker's caps (main/breaker.ts
 * tokensOf), the per-agent budget bar and the fleet header (renderer
 * useTelemetry totalTokens / fleetTokenTotal). If any of them counted a
 * different formula, the bar could look calm on the beat the breaker trips.
 * Changing what this counts changes when the breaker trips — that is a
 * spending-policy decision (t-578), not a display tweak.
 */
export interface UsageTokenKinds {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export function usageTokens(s: UsageTokenKinds | null | undefined): number {
  return s ? s.input + s.output + s.cacheRead + s.cacheCreation : 0;
}
