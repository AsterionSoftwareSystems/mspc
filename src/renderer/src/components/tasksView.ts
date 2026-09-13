/**
 * t-566 S4 (0.5.2 key-001's Board / List / Cards switcher): the view a viewer last picked, kept in
 * this renderer's localStorage, so it is per viewer like the other cth.* UI memory. Board is the
 * default. Any storage failure or unknown value falls back to Board and never throws: it is only a
 * convenience, never state that has to survive.
 */

export type TasksView = 'board' | 'list' | 'cards';
export const TASKS_VIEWS: TasksView[] = ['board', 'list', 'cards'];
export const TASKS_VIEW_KEY = 'cth.tasksView';

type ViewStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void } | null | undefined;

export function readTasksView(storage: ViewStorage): TasksView {
  try {
    const v = storage?.getItem(TASKS_VIEW_KEY) ?? '';
    return (TASKS_VIEWS as string[]).includes(v) ? (v as TasksView) : 'board';
  } catch {
    return 'board';
  }
}

export function writeTasksView(storage: ViewStorage, view: TasksView): void {
  try { storage?.setItem(TASKS_VIEW_KEY, view); } catch { /* a convenience only: never block the switch */ }
}

/** window.localStorage, or null where it is unavailable (it can throw on access). */
export function browserStorage(): ViewStorage {
  try { return window.localStorage; } catch { return null; }
}
