/** t-516 C2 (Jim t-512 item 10): a poll tick that runs only while the window is
 *  visible. Nothing is paused or re-armed: the timer keeps its schedule, and a
 *  tick that fires while the window is hidden (minimised, another desktop) is
 *  simply skipped, saving the IPC and CPU of refreshing what nobody can see. The
 *  next visible tick refreshes as before. */
export function whenVisible<A extends unknown[]>(tick: (...args: A) => unknown): (...args: A) => void {
  return (...args: A) => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void tick(...args);
  };
}
