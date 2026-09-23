/**
 * t-806: the manual-transfer secret scanner, by CONTENT.
 *
 * The name check (`manualTransferFileAllowed` in index.ts) refuses `.env`, `id_rsa`, `secrets.json`
 * and friends — but the operator picks a file, and a private key pasted into `notes.txt` has an
 * innocent name. This looks at the bytes the offer is about to carry.
 *
 * Every pattern here is high-precision on purpose: a false positive blocks a legitimate send and
 * teaches the operator to route around the scanner. So these are credential FORMATS with fixed
 * prefixes and lengths — not the words "token", "secret" or "private key", which appear in plenty
 * of ordinary reports. A prose mention must pass; the credential itself must not.
 */

const SECRET_PATTERNS: ReadonlyArray<readonly [kind: string, pattern: RegExp]> = [
  // RSA / EC / DSA / OPENSSH / ENCRYPTED / bare PKCS#8 — every PEM private key shares this armor.
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['stripe-live-key', /\b[rs]k_live_[0-9A-Za-z]{24,}\b/]
];

/**
 * The kind of credential found in `bytes`, or null when none is. Returns the KIND only, never the
 * match: the refusal is shown to the operator and logged, and must not carry the secret with it.
 * Read as latin1 so every byte maps to one char and a key inside a binary file is still seen.
 */
export function secretContentKind(bytes: Buffer): string | null {
  const text = bytes.toString('latin1');
  for (const [kind, pattern] of SECRET_PATTERNS) if (pattern.test(text)) return kind;
  return null;
}
