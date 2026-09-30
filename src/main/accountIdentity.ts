// t-948 — WHO is logged in to an account, so the operator can tell accounts apart ("puede ser
// el email o nombre de usuario"). The ONE module that opens a file inside an account dir; the
// login-state probes (main/claudeProfiles.ts, shared/codexAccounts.ts) stay existence-only and
// keep their static guards.
//
// The rule here is narrow and by construction: each reader opens one known file, pulls ONE
// field that names a person, passes it through sanitizeAccountIdentity (which refuses anything
// shaped like a token or a key), and returns only that string. Nothing else read is returned,
// stored, logged or put in an error: every failure is a silent `undefined`, so the worst case is
// "no identity shown", never a leak.
//
//  - Claude: the CLI's profile record, `.claude.json` — at the root of CLAUDE_CONFIG_DIR for a
//    profile, at ~/.claude.json for the CLI's own login (~/.claude). It is the CLI's settings
//    and account record, not the credential (that is `.credentials.json`, never opened);
//    `oauthAccount.emailAddress` is the field. An API-key login has no oauthAccount: undefined.
//  - Codex: `auth.json` IS the credential file — the card (t-948) asks for "lo equivalente en
//    auth.json, sin exponer tokens". The only place Codex records the person is the `email`
//    claim inside `tokens.id_token`, so the reader decodes that claim and nothing else. The
//    id_token's signature is not checked: this is a label for the operator's own machine,
//    not an authentication decision. access/refresh tokens and API keys are never touched
//    beyond the JSON parse that has to see the whole file.

import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { sanitizeAccountIdentity } from '../shared/claudeProfiles';
import { CODEX_AUTH_FILE } from '../shared/codexAccounts';

/** The CLI's `.claude.json` also holds per-project history and can grow large; past this it
 *  is not parsed (no identity shown) rather than stalling the Accounts screen. */
const CLAUDE_RECORD_MAX_BYTES = 64 * 1024 * 1024;
/** An auth.json is a few KB; anything bigger is not one. */
const CODEX_AUTH_MAX_BYTES = 256 * 1024;

type Cached = { mtimeMs: number; size: number; identity: string | undefined };
const cache = new Map<string, Cached>();

/** Read `file` (at most `max` bytes) and hand its parsed JSON to `pick`, memoised on
 *  mtime+size so listing the accounts again does not re-parse an unchanged record. */
function identityFromJsonFile(file: string, max: number, pick: (json: unknown) => unknown): string | undefined {
  let st;
  try { st = statSync(file); } catch { cache.delete(file); return undefined; }
  if (!st.isFile() || st.size > max) return undefined;
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.identity;
  let identity: string | undefined;
  try { identity = sanitizeAccountIdentity(pick(JSON.parse(readFileSync(file, 'utf8')))); }
  catch { identity = undefined; }
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, identity });
  return identity;
}

const field = (o: unknown, k: string): unknown =>
  o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined;

/** Where the Claude CLI keeps its profile record for `configDir`. The CLI's own default dir
 *  keeps it OUTSIDE, as a sibling file (~/.claude -> ~/.claude.json); any CLAUDE_CONFIG_DIR
 *  keeps it inside. Derived from the dir it is given, never from the real home, so a test's
 *  temporary "builtin" dir never reads the operator's record. */
export function claudeRecordPath(configDir: string, opts: { builtin?: boolean } = {}): string {
  const dir = configDir.replace(/[\\/]+$/, '');
  return opts.builtin ? join(dirname(dir), `${basename(dir)}.json`) : join(dir, '.claude.json');
}

/** The email the Claude login recorded for `configDir`, or undefined. */
export function claudeIdentity(configDir: string, opts: { builtin?: boolean } = {}): string | undefined {
  return identityFromJsonFile(claudeRecordPath(configDir, opts), CLAUDE_RECORD_MAX_BYTES,
    (j) => field(field(j, 'oauthAccount'), 'emailAddress'));
}

/** The `email` claim of a JWT's payload, or undefined. Decodes; never verifies. */
export function jwtEmailClaim(token: unknown): unknown {
  if (typeof token !== 'string') return undefined;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return undefined;
  try { return field(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')), 'email'); }
  catch { return undefined; }
}

/** The email a Codex login recorded in `accountDir`, or undefined. */
export function codexIdentity(accountDir: string): string | undefined {
  return identityFromJsonFile(join(accountDir, CODEX_AUTH_FILE), CODEX_AUTH_MAX_BYTES,
    (j) => jwtEmailClaim(field(field(j, 'tokens'), 'id_token')));
}
