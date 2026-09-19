import type { QueuedMessage } from './store';

/**
 * t-751 (t-749 cut a): a queued message whose PTY write failed counts that failure ON the message, so the
 * count is persisted with the queue and MAX_SEND_ATTEMPTS is reached across launches. It used to live in
 * the drain's in-memory map: a Codex that died mid-write was archived 1.5 s later, the next launch started
 * the count again at 0, and the same message killed the same agent on every launch (t-749 §3).
 */
export function withWriteFailure(
  queue: readonly QueuedMessage[],
  messageId: string,
  max: number
): { queue: QueuedMessage[]; attempts: number; dropped: boolean } {
  const target = queue.find((m) => m.id === messageId);
  if (!target) return { queue: [...queue], attempts: 0, dropped: false };
  const attempts = (target.failedWrites ?? 0) + 1;
  if (attempts >= max) return { queue: queue.filter((m) => m.id !== messageId), attempts, dropped: true };
  return { queue: queue.map((m) => (m.id === messageId ? { ...m, failedWrites: attempts } : m)), attempts, dropped: false };
}
