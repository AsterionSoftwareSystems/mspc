/**
 * t-2010: main-window size limits that fit the screen the window opens on. Pure (no electron import), so it is
 * tested without a display.
 *
 * WHY: the window used to carry a FIXED minimum of 1280x800 and a default of 1440x900. On a 1366x768 display
 * (the human's Intel Mac) the work area is shorter than 800, so the window was born taller than the screen and
 * could not be resized at all: macOS will not shrink a window below its minimum. Any small screen had the same
 * problem, not only macOS.
 *
 * THE RULE, per dimension: 1280x800 stays the minimum wherever it fits in the work area. Where it does not fit,
 * the minimum drops to the FLOOR (960x600), so the window can still be resized. A work area smaller than even the
 * floor gets the work area itself. The default and restored sizes are then clamped into [minimum, work area], and
 * a restored position is pulled back inside the work area.
 */

export interface Size { width: number; height: number }
export interface Rect extends Size { x: number; y: number }

export const DEFAULT_WIN: Size = { width: 1440, height: 900 };
export const MIN_WIN: Size = { width: 1280, height: 800 };
export const MIN_WIN_FLOOR: Size = { width: 960, height: 600 };

function minAxis(preferred: number, floor: number, available: number): number {
  if (preferred <= available) return preferred;
  return Math.min(floor, available);
}

/** The minimum window size for a display whose work area is `workArea`. */
export function minSizeFor(workArea: Size): Size {
  return {
    width: minAxis(MIN_WIN.width, MIN_WIN_FLOOR.width, Math.floor(workArea.width)),
    height: minAxis(MIN_WIN.height, MIN_WIN_FLOOR.height, Math.floor(workArea.height))
  };
}

/** `size` clamped to at least `min` and at most the work area (the work area wins if they disagree). */
export function fitSize(size: Size, min: Size, workArea: Size): Size {
  const w = Math.floor(workArea.width), h = Math.floor(workArea.height);
  return {
    width: Math.min(w, Math.max(min.width, Math.round(size.width))),
    height: Math.min(h, Math.max(min.height, Math.round(size.height)))
  };
}

/** A position that keeps a window of `size` inside the work area `wa` (size must already fit). */
export function fitPosition(pos: { x: number; y: number }, size: Size, wa: Rect): { x: number; y: number } {
  return {
    x: Math.max(wa.x, Math.min(Math.round(pos.x), wa.x + wa.width - size.width)),
    y: Math.max(wa.y, Math.min(Math.round(pos.y), wa.y + wa.height - size.height))
  };
}

/** Everything createWindow needs for one display: the minimum, and the size (and position, when one was given)
 *  the window opens with. `want` is the restored/cascaded geometry, or null for the default size. */
export function windowGeometryFor(want: Partial<Rect> | null, workArea: Rect):
  { min: Size; size: Size; pos: { x: number; y: number } | null } {
  const min = minSizeFor(workArea);
  const size = fitSize(want && typeof want.width === 'number' && typeof want.height === 'number'
    ? { width: want.width, height: want.height } : DEFAULT_WIN, min, workArea);
  const pos = want && typeof want.x === 'number' && typeof want.y === 'number'
    ? fitPosition({ x: want.x, y: want.y }, size, workArea) : null;
  return { min, size, pos };
}
