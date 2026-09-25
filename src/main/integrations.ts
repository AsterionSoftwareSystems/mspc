/**
 * Integrations registry + encrypted secret store (Phase 2 foundation, main process).
 *
 * Two responsibilities, deliberately separated from the broker:
 *   1. Registry — config-backed CRUD over IntegrationRecord metadata (NO secrets).
 *   2. Secret store — secrets ENCRYPTED AT REST via Electron `safeStorage`, kept in a
 *      file SEPARATE from config.json, decrypted only here, only in main.
 *
 * The broker (src/main/integrationBroker.ts) is electron-free and receives `getRecord`
 * + `getSecret` from here by injection, so it stays unit-testable without electron.
 *
 * SECURITY: a secret is never written unless `safeStorage.isEncryptionAvailable()`
 * (fail closed — no plaintext fallback), never returned to the renderer, never logged,
 * never placed in agent env/transcript, never echoed in any response. Records carry
 * only a `secretRef` handle.
 *
 * Contract: hive/docs/integrations-spec.md.
 */
import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type IntegrationRecord,
  type IntegrationRecordView,
  validateIntegrationRecord,
  authTypeNeedsSecret,
  secretRefFor,
  INTEGRATION_ERRORS_NS
} from '../shared/integrations';
import { codedText } from '../shared/codedError';
import { readConfig, writeConfig } from './config';
import { mainT } from './i18n';

// ─── Registry (config-backed) ────────────────────────────────────────────────

/** An entry of the stored array that is actually a record. `config.json` is a file, so the
 *  element type is a promise TypeScript cannot keep at runtime — see `storedRecords`. */
const isRecord = (entry: unknown): entry is IntegrationRecord => !!entry && typeof entry === 'object';

/** The stored array with its CONTAINER coerced but its ELEMENTS untouched. Only the write-back
 *  path needs this: it is the one caller that has to know what it is about to discard. Every
 *  other reader wants `listRecords()`. */
function storedRecords(): unknown[] {
  const stored: unknown = readConfig().integrations;
  return Array.isArray(stored) ? stored : [];
}

/**
 * All registered integration records (metadata only).
 *
 * t-824 — THE FILTER LIVES HERE BECAUSE THIS IS THE ONLY DOOR. t-821 fixed the two readers whose
 * crashes had been observed (`enabledIds`, `listRecordsRedacted`) and left three that nobody had
 * looked at: `getRecord` read `.id` off `null`, and `upsertRecord`/`removeRecord` reached the same
 * line through it and through their own `.filter`. Enumerating the readers rather than guessing at
 * them is what turned "one more site" into five, all of which come through this function — so one
 * filter at the choke point covers them, and covers the next reader somebody adds without knowing
 * any of this history.
 *
 * That makes the two per-site guards from t-821 REDUNDANT, and redundant is not free: a guard the
 * belt already covers cannot be removal-red, because removing it changes nothing a test can see.
 * Keeping both would have left two guards that no longer prove anything and quietly train the next
 * reader that these filters are decorative. They are removed in the same commit; `redactConfig`
 * keeps its own, because it is `shared/` and is handed configs that never came through `readConfig`.
 *
 * Coerce, do not validate: a non-object entry is DROPPED, not repaired into a phantom record.
 */
export function listRecords(): IntegrationRecord[] {
  return storedRecords().filter(isRecord);
}

/**
 * The write-back consequence, said out loud where it happens.
 *
 * `upsertRecord` and `removeRecord` rebuild the list from `listRecords()`, which is now filtered,
 * so the next write does not merely tolerate the junk on disk — it DROPS IT from the file. That is
 * the desirable behaviour (the config heals itself) but it rewrites bytes a human may have typed,
 * and a destructive edit nobody announced is the "silent save" family in reverse. The read side
 * coerces in silence; the write side, which is where the data actually stops existing, says so.
 */
function noteWriteBackDiscard(op: string): void {
  const dropped = storedRecords().filter((entry) => !isRecord(entry)).length;
  if (dropped > 0) {
    console.warn(
      `[integrations] ${op}: ${dropped} non-object ${dropped === 1 ? 'entry' : 'entries'} in ` +
        'config.json `integrations` will not survive this rewrite — they are dropped from disk'
    );
  }
}

/** Look up one record by id. */
export function getRecord(id: string): IntegrationRecord | undefined {
  return listRecords().find((r) => r.id === id);
}

/** Ids of integrations a worker may use right now (enabled, and — for secret auth —
 *  actually holding a stored secret). This is the default capability scope granted to
 *  every ephemeral worker. */
export function enabledIds(): string[] {
  // t-821 R2 found the null element here — this reader is not a redaction door, which is exactly
  // why it was easy to miss. t-824 moved the filter into `listRecords()`, the one door all five
  // readers come through, so the guard that used to sit on this line is gone rather than duplicated.
  return listRecords()
    .filter((r) => r.enabled && (!authTypeNeedsSecret(r.authType) || hasSecret(r.secretRef)))
    .map((r) => r.id);
}

/** Create or replace a record (validated). Stamps createdAt/updatedAt; preserves the
 *  original createdAt on update. Does NOT touch the secret store. */
export function upsertRecord(input: unknown): { ok: true; record: IntegrationRecordView } | { ok: false; error: string } {
  const v = validateIntegrationRecord(input);
  // t-590 S11: Settings shows the refusal as it arrives — render it in the UI language here.
  if (!v.ok) return { ok: false, error: codedText(mainT, INTEGRATION_ERRORS_NS, v.error) };
  const now = Date.now();
  const existing = getRecord(v.value.id);
  const record: IntegrationRecord = {
    ...v.value,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
  const next = listRecords().filter((r) => r.id !== record.id);
  next.push(record);
  noteWriteBackDiscard('upsertRecord');
  writeConfig({ integrations: next });
  // t-787 R2d: answer in the SAME shape `integrations:list` answers in. `secretRef` is a handle,
  // not a value, and it is `secretRefFor(id)` — the renderer can compute it from the id it just
  // sent, so nothing here was ever disclosed. What was wrong is that one family answered in two
  // shapes, and that the preload states the rule ("a secret value is NEVER returned over IPC")
  // two lines above a type that broke it. Third time this exact pattern has turned up on this
  // card: the read door redacted, its write sibling forgotten.
  return { ok: true, record: redactRecord(record) };
}

/** Remove a record AND its stored secret. */
export function removeRecord(id: string): { ok: boolean } {
  const next = listRecords().filter((r) => r.id !== id);
  noteWriteBackDiscard('removeRecord');
  writeConfig({ integrations: next });
  deleteSecret(secretRefFor(id));
  return { ok: true };
}

/** The renderer-safe shape of ONE record: the secretRef handle redacted to a boolean. */
export function redactRecord(r: IntegrationRecord): IntegrationRecordView {
  const { secretRef, ...rest } = r;
  return { ...rest, hasSecret: !!secretRef && hasSecret(secretRef) };
}

/** Records with the secretRef redacted to a boolean — the renderer-safe shape. */
export function listRecordsRedacted(): IntegrationRecordView[] {
  // t-821 R2 put a filter on this line because `redactRecord` destructures its argument and one
  // null element took out `integrations:list`. t-824 moved it to `listRecords()`; the projection
  // through `redactRecord` — the invariant this function exists for — is unchanged.
  return listRecords().map(redactRecord);
}

// ─── Secret store (encrypted at rest) ────────────────────────────────────────

function secretsPath(): string {
  return join(app.getPath('userData'), 'integration-secrets.json');
}

function readSecretBlob(): Record<string, string> {
  const p = secretsPath();
  if (!existsSync(p)) return {};
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSecretBlob(blob: Record<string, string>): void {
  const p = secretsPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(blob, null, 2), { encoding: 'utf8', mode: 0o600 });
}

/** Store a secret ENCRYPTED. Fail closed if OS encryption is unavailable (never
 *  writes plaintext). The plaintext is used only to encrypt and is not retained. */
export function setSecret(secretRef: string, plaintext: string): { ok: boolean; error?: string } {
  if (!secretRef) return { ok: false, error: 'secretRef required' };
  if (typeof plaintext !== 'string' || plaintext === '') return { ok: false, error: 'secret required' };
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'OS secret encryption is unavailable; refusing to store a secret in plaintext' };
    }
    const cipher = safeStorage.encryptString(plaintext).toString('base64');
    const blob = readSecretBlob();
    blob[secretRef] = cipher;
    writeSecretBlob(blob);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Decrypt a secret. MAIN-INTERNAL ONLY — never expose this over IPC. Returns
 *  undefined if absent or undecryptable (the broker maps that to 503 no_secret). */
export function getSecret(secretRef: string | undefined): string | undefined {
  if (!secretRef) return undefined;
  const cipher = readSecretBlob()[secretRef];
  if (!cipher) return undefined;
  try {
    if (!safeStorage.isEncryptionAvailable()) return undefined;
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
  } catch {
    return undefined;
  }
}

/** Whether a secret is stored for this ref (no decryption). */
export function hasSecret(secretRef: string | undefined): boolean {
  if (!secretRef) return false;
  return !!readSecretBlob()[secretRef];
}

/** Delete a stored secret. Idempotent. */
export function deleteSecret(secretRef: string | undefined): void {
  if (!secretRef) return;
  const blob = readSecretBlob();
  if (secretRef in blob) {
    delete blob[secretRef];
    if (Object.keys(blob).length === 0) {
      try { rmSync(secretsPath(), { force: true }); } catch { /* best-effort */ }
    } else {
      writeSecretBlob(blob);
    }
  }
}
