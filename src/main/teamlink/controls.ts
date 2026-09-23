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

import type { PeerControls, PeerWriteFailure, PeerWriteResult } from './teamlink';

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

/** C5/C8's shape check, unchanged: three real booleans and a team_id, or nothing happens. A
 *  missing switch is NOT read as `false` — that would let a partial payload revoke a permission
 *  the operator never touched. */
export function peerControlsRequest(link: PeerControlWriter | null, arg: unknown): IpcResult {
  if (!link || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { team_id?: unknown; orchestrationConsent?: unknown; shareCapabilities?: unknown; shareResources?: unknown };
  if (typeof value.team_id !== 'string' || typeof value.orchestrationConsent !== 'boolean'
    || typeof value.shareCapabilities !== 'boolean' || typeof value.shareResources !== 'boolean') {
    return { ok: false, error: 'invalid request' };
  }
  return verdict(link.setPeerControls(value.team_id, {
    shareCapabilities: value.shareCapabilities,
    shareResources: value.shareResources,
    orchestrationConsent: value.orchestrationConsent
  }));
}

/** t-766: the verdict is the store's, not the handler's. */
export function unpairRequest(link: PeerControlWriter | null, teamId: unknown): IpcResult {
  if (!link || typeof teamId !== 'string') return { ok: false, error: 'invalid request' };
  return verdict(link.unpinPeer(teamId));
}
