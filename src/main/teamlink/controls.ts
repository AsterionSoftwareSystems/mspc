/**
 * t-772 — the Teams IPC decisions that used to live inline in index.ts, where nothing could test
 * them. Pure: no electron, no ipcMain, no transport. index.ts keeps the `ipcMain.handle(...)`
 * registration (the one place a channel name may be bound) and hands the argument straight here.
 *
 * Why the move is the fix and not just tidying: both handlers this replaces ended in a literal
 * `return { ok: true }` that no failure could reach — `teams:unpair` called a void unpinPeer and
 * reported success unconditionally (t-766), and `teams:setPeerControls` made two writes and
 * reported one verdict, so a half-applied change came back as "trusted peer not found". The
 * verdict now comes from the write, and a reviewer can watch it do so without an app.
 */

import type { PeerControls, PeerWriteFailure, PeerWriteResult, SelfPatchResult } from './teamlink';

/** Exactly what these two handlers need of TeamLink — the seam the tests drive, and a narrow
 *  enough surface that nothing else can be reached through it. */
export interface PeerControlWriter {
  setPeerControls(teamId: string, controls: PeerControls): PeerWriteResult;
  unpinPeer(teamId: string): PeerWriteResult;
}

export type IpcResult = { ok: true } | { ok: false; error: string };

/** What the operator is told. Each string names the state of the STORE, not of the request: after
 *  a refusal the honest question is "is the peer still trusted?", and these answer it. */
export function peerWriteErrorMessage(reason: PeerWriteFailure): string {
  switch (reason) {
    case 'no-hive-root': return 'the hive is locked: nothing was changed';
    case 'store-unreadable': return 'teams.json could not be read: nothing was changed';
    case 'peer-not-found': return 'trusted peer not found';
    case 'write-refused': return 'teams.json could not be written: nothing was changed';
  }
}

const verdict = (r: PeerWriteResult): IpcResult => (r.ok ? { ok: true } : { ok: false, error: peerWriteErrorMessage(r.reason) });

/** C5/C8's shape check, now FOUR real booleans and a team_id (t-799 added codeTransferConsent),
 *  or nothing happens. A missing switch is NOT read as `false` — that would let a partial payload
 *  revoke a permission the operator never touched, and code-transfer consent is the last one that
 *  should be revocable by omission. */
export function peerControlsRequest(link: PeerControlWriter | null, arg: unknown): IpcResult {
  if (!link || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { team_id?: unknown; orchestrationConsent?: unknown; codeTransferConsent?: unknown; shareCapabilities?: unknown; shareResources?: unknown };
  if (typeof value.team_id !== 'string' || typeof value.orchestrationConsent !== 'boolean'
    || typeof value.codeTransferConsent !== 'boolean'
    || typeof value.shareCapabilities !== 'boolean' || typeof value.shareResources !== 'boolean') {
    return { ok: false, error: 'invalid request' };
  }
  return verdict(link.setPeerControls(value.team_id, {
    shareCapabilities: value.shareCapabilities,
    shareResources: value.shareResources,
    orchestrationConsent: value.orchestrationConsent,
    codeTransferConsent: value.codeTransferConsent
  }));
}

/** t-766: the verdict is the store's, not the handler's. */
export function unpairRequest(link: PeerControlWriter | null, teamId: unknown): IpcResult {
  if (!link || typeof teamId !== 'string') return { ok: false, error: 'invalid request' };
  return verdict(link.unpinPeer(teamId));
}

/** t-772 R1/M3 (Ryan): the three self-rename channels had the same shape as the unpair one —
 *  `{ ok: true, codename: … }` over a patch that may never have reached teams.json. The name is
 *  still returned on a refusal, because the panel has to show SOMETHING, and what it shows is now
 *  the stored name rather than the one the operator typed. */
export interface SelfRenamer {
  renameCodename(next: string): SelfPatchResult;
  resetCodename(): SelfPatchResult;
  renameTeam(next: string): SelfPatchResult;
  currentCodename(): string;
}

export type SelfRenameResult =
  | { ok: true; codename: string; team_name?: string }
  | { ok: false; error: string; codename: string; team_name?: string };

export function selfRenameRequest(link: SelfRenamer | null, kind: 'codename' | 'resetCodename' | 'teamName', next: unknown): SelfRenameResult {
  if (!link) return { ok: false, error: 'teams is not enabled', codename: '' };
  if (kind !== 'resetCodename' && (typeof next !== 'string' || !next.trim())) {
    return { ok: false, error: 'invalid name', codename: link.currentCodename() };
  }
  const result = kind === 'codename' ? link.renameCodename(next as string)
    : kind === 'resetCodename' ? link.resetCodename()
      : link.renameTeam(next as string);
  // Read the codename back through the same door the UI uses, so a refused rename shows what is
  // actually stored (naming.ts derives it when there is no override).
  const codename = link.currentCodename();
  const team_name = result.record.team_name;
  return result.ok ? { ok: true, codename, team_name } : { ok: false, error: peerWriteErrorMessage(result.reason), codename, team_name };
}
