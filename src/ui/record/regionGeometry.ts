/**
 * Geometry of the region picker selection (Requirements 1.2, 1.3). Pure functions, no DOM.
 *
 * Units: DIP (CSS pixels) relative to the picker window, which covers exactly one display, so
 * (0, 0) is the display's top-left and `bounds` is its size. Every function returns a rect that
 * lies inside `bounds` and is at least `minSize` on each side (unless the display itself is
 * smaller). `snapToPixelGrid` produces the physical size shown to the user and sent to main.
 *
 * Aspect lock: corner handles (and drawing a new selection) keep the ratio with the opposite
 * corner fixed; the size follows the pointer projected onto the ratio's diagonal, so moving the
 * pointer along either axis both grows and shrinks the selection. Edge handles change one
 * dimension and adjust the other symmetrically around the selection's center.
 */
import type { Point, Rect, Size } from '../../domain/coords';
import type { AspectLock } from '../../shared/capture';

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

/** Clockwise from the top-left corner. */
export const RESIZE_HANDLES: readonly ResizeHandle[] = Object.freeze([
  'nw',
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
]);

export interface Constraints {
  /** Display size in DIP. */
  readonly bounds: Size;
  /** Minimum selection side in DIP (64 physical px / devicePixelRatio). */
  readonly minSize: number;
  /** A moving edge within this distance (DIP) of a display edge snaps onto it. */
  readonly snap: number;
}

const RATIOS: Readonly<Record<Exclude<AspectLock, 'free'>, number>> = Object.freeze({
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:3': 4 / 3,
});

/** Width / height for a lock, or null for `free`. */
export function aspectRatio(lock: AspectLock): number | null {
  return lock === 'free' ? null : RATIOS[lock];
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Smallest width with ratio `r` whose width and height are both at least `minSize`. */
function minWidthForRatio(r: number, minSize: number): number {
  return Math.max(minSize, minSize * r);
}

// ---------------------------------------------------------------------------------------------
// Clamping and snapping
// ---------------------------------------------------------------------------------------------

/** Shrinks `rect` to fit `bounds` if needed, then shifts it inside. */
export function clampRect(rect: Rect, bounds: Size): Rect {
  const width = Math.min(rect.width, bounds.width);
  const height = Math.min(rect.height, bounds.height);
  return {
    x: clamp(rect.x, 0, bounds.width - width),
    y: clamp(rect.y, 0, bounds.height - height),
    width,
    height,
  };
}

function clampPoint(p: Point, bounds: Size): Point {
  return { x: clamp(p.x, 0, bounds.width), y: clamp(p.y, 0, bounds.height) };
}

/** Moves each coordinate within `snap` of a display edge onto that edge. */
function snapPoint(p: Point, c: Constraints): Point {
  const snapAxis = (v: number, size: number): number => {
    if (v <= c.snap) return 0;
    if (size - v <= c.snap) return size;
    return v;
  };
  return { x: snapAxis(p.x, c.bounds.width), y: snapAxis(p.y, c.bounds.height) };
}

/**
 * One free dimension growing away from a fixed edge: at most `available`, snapped to it when
 * within `snap`, at least `minSize`.
 */
function fitSpan(desired: number, available: number, c: Constraints): number {
  let span = Math.min(desired, available);
  if (available - span <= c.snap) span = available;
  return Math.max(span, c.minSize);
}

// ---------------------------------------------------------------------------------------------
// Drawing and corner resize
// ---------------------------------------------------------------------------------------------

/**
 * Size of a selection spanning from a fixed corner towards the pointer.
 * `desired` is the pointer's distance from the corner per axis, `available` the room up to the
 * display edges in the drag direction.
 */
function fitCornerSize(desired: Size, available: Size, ratio: number | null, c: Constraints): Size {
  if (ratio === null) {
    return {
      width: fitSpan(desired.width, available.width, c),
      height: fitSpan(desired.height, available.height, c),
    };
  }
  // Project the pointer onto the diagonal (ratio, 1).
  const t = (desired.width * ratio + desired.height) / (ratio * ratio + 1);
  const maxWidth = Math.min(available.width, available.height * ratio);
  let width = Math.min(t * ratio, maxWidth);
  if (Math.min(available.width - width, available.height - width / ratio) <= c.snap) width = maxWidth;
  width = Math.max(width, minWidthForRatio(ratio, c.minSize));
  return { width, height: width / ratio };
}

function resizeFromAnchor(anchor: Point, pointer: Point, ratio: number | null, c: Constraints): Rect {
  const a = clampPoint(anchor, c.bounds);
  const dx = pointer.x - a.x;
  const dy = pointer.y - a.y;
  const towardsRight = dx >= 0;
  const towardsBottom = dy >= 0;
  const size = fitCornerSize(
    { width: Math.abs(dx), height: Math.abs(dy) },
    {
      width: towardsRight ? c.bounds.width - a.x : a.x,
      height: towardsBottom ? c.bounds.height - a.y : a.y,
    },
    ratio,
    c,
  );
  return clampRect(
    {
      x: towardsRight ? a.x : a.x - size.width,
      y: towardsBottom ? a.y : a.y - size.height,
      ...size,
    },
    c.bounds,
  );
}

/**
 * Selection drawn by dragging from `start` to `current`. The start point is clamped to the
 * display and snapped to nearby edges; dragging past it in any direction flips the selection.
 */
export function createFromDrag(start: Point, current: Point, lock: AspectLock, c: Constraints): Rect {
  const anchor = snapPoint(clampPoint(start, c.bounds), c);
  return resizeFromAnchor(anchor, current, aspectRatio(lock), c);
}

// ---------------------------------------------------------------------------------------------
// Handle resize
// ---------------------------------------------------------------------------------------------

/** Swaps the x and y axes, so vertical edges reuse the horizontal-edge code. */
function transpose(r: Rect): Rect {
  return { x: r.y, y: r.x, width: r.height, height: r.width };
}

/** Resize from the east or west edge, `start` being the selection when the drag began. */
function resizeHorizontalEdge(
  start: Rect,
  side: 'e' | 'w',
  dx: number,
  ratio: number | null,
  c: Constraints,
): Rect {
  const { width: W, height: H } = c.bounds;
  const fixed = side === 'e' ? start.x : start.x + start.width;
  const moving = side === 'e' ? start.x + start.width + dx : start.x + dx;
  const towardsRight = moving - fixed >= 0;
  const available = towardsRight ? W - fixed : fixed;
  const desired = Math.abs(moving - fixed);

  let width: number;
  let height: number;
  let y: number;
  if (ratio === null) {
    width = fitSpan(desired, available, c);
    height = start.height;
    y = start.y;
  } else {
    const maxWidth = Math.min(available, H * ratio);
    width = Math.min(desired, maxWidth);
    if (available - width <= c.snap || H - width / ratio <= c.snap) width = maxWidth;
    width = Math.max(width, minWidthForRatio(ratio, c.minSize));
    height = width / ratio;
    // Grow or shrink symmetrically around the center line; shift only if it would leave the display.
    y = clamp(start.y + start.height / 2 - height / 2, 0, H - height);
  }
  return clampRect({ x: towardsRight ? fixed : fixed - width, y, width, height }, c.bounds);
}

/**
 * Selection after dragging `handle` by `delta` (pointer movement since the drag began).
 * `start` is the selection at the beginning of the drag, so the result depends only on the total
 * movement, not on how many pointer events arrived.
 */
export function resizeRect(
  start: Rect,
  handle: ResizeHandle,
  delta: Point,
  lock: AspectLock,
  c: Constraints,
): Rect {
  const ratio = aspectRatio(lock);
  const left = start.x;
  const top = start.y;
  const right = start.x + start.width;
  const bottom = start.y + start.height;

  switch (handle) {
    case 'se':
      return resizeFromAnchor({ x: left, y: top }, { x: right + delta.x, y: bottom + delta.y }, ratio, c);
    case 'nw':
      return resizeFromAnchor({ x: right, y: bottom }, { x: left + delta.x, y: top + delta.y }, ratio, c);
    case 'ne':
      return resizeFromAnchor({ x: left, y: bottom }, { x: right + delta.x, y: top + delta.y }, ratio, c);
    case 'sw':
      return resizeFromAnchor({ x: right, y: top }, { x: left + delta.x, y: bottom + delta.y }, ratio, c);
    case 'e':
    case 'w':
      return resizeHorizontalEdge(start, handle, delta.x, ratio, c);
    case 'n':
    case 's': {
      const transposed: Constraints = {
        ...c,
        bounds: { width: c.bounds.height, height: c.bounds.width },
      };
      return transpose(
        resizeHorizontalEdge(
          transpose(start),
          handle === 's' ? 'e' : 'w',
          delta.y,
          ratio === null ? null : 1 / ratio,
          transposed,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Move, nudge, aspect change
// ---------------------------------------------------------------------------------------------

/** Selection dragged by `delta` from `start`: kept inside the display, edges snap to its edges. */
export function moveRect(start: Rect, delta: Point, c: Constraints): Rect {
  const snapAxis = (pos: number, size: number, limit: number): number => {
    const clamped = clamp(pos, 0, limit - size);
    if (clamped <= c.snap) return 0;
    if (limit - (clamped + size) <= c.snap) return limit - size;
    return clamped;
  };
  const rect = clampRect(start, c.bounds);
  return {
    ...rect,
    x: snapAxis(rect.x + delta.x, rect.width, c.bounds.width),
    y: snapAxis(rect.y + delta.y, rect.height, c.bounds.height),
  };
}

/** Keyboard nudge: moves by exactly (dx, dy) DIP, clamped, without snapping. */
export function nudgeRect(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
  return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, bounds);
}

/**
 * Re-fits the selection to a new aspect lock around its center, keeping its area where the
 * display allows. `free` leaves the selection unchanged (only clamped).
 */
export function refitAspect(rect: Rect, lock: AspectLock, c: Constraints): Rect {
  const ratio = aspectRatio(lock);
  if (ratio === null) return clampRect(rect, c.bounds);

  let width = Math.sqrt(rect.width * rect.height * ratio);
  width = Math.min(width, c.bounds.width, c.bounds.height * ratio);
  width = Math.max(width, minWidthForRatio(ratio, c.minSize));
  const height = width / ratio;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return clampRect({ x: cx - width / 2, y: cy - height / 2, width, height }, c.bounds);
}

// ---------------------------------------------------------------------------------------------
// Physical pixels
// ---------------------------------------------------------------------------------------------

export interface PixelSnappedRect {
  /** The selection aligned to physical pixels, still in DIP (what the picker sends to main). */
  readonly dip: Rect;
  /** The same selection in physical pixels relative to the display (what the user sees). */
  readonly physical: Rect;
}

/**
 * Aligns the selection to whole physical pixels. With an aspect lock the physical height is
 * derived from the rounded width, so the ratio holds to within one pixel.
 *
 * `physicalBounds` is the display's exact physical size when known. Without it the limit is
 * `bounds × dpr` rounded, which can be one pixel too large at fractional scale factors because
 * the window size in DIP is itself rounded.
 */
export function snapToPixelGrid(
  rect: Rect,
  devicePixelRatio: number,
  lock: AspectLock,
  bounds: Size,
  physicalBounds?: Size,
): PixelSnappedRect {
  const dpr = devicePixelRatio;
  const ratio = aspectRatio(lock);
  const maxWidth = physicalBounds?.width ?? Math.round(bounds.width * dpr);
  const maxHeight = physicalBounds?.height ?? Math.round(bounds.height * dpr);

  let width = Math.min(Math.max(Math.round(rect.width * dpr), 1), maxWidth);
  let height = ratio === null ? Math.round(rect.height * dpr) : Math.round(width / ratio);
  height = Math.max(height, 1);
  if (height > maxHeight) {
    height = maxHeight;
    if (ratio !== null) width = Math.min(Math.round(height * ratio), maxWidth);
  }
  const x = clamp(Math.round(rect.x * dpr), 0, maxWidth - width);
  const y = clamp(Math.round(rect.y * dpr), 0, maxHeight - height);

  return {
    physical: { x, y, width, height },
    dip: { x: x / dpr, y: y / dpr, width: width / dpr, height: height / dpr },
  };
}

// ---------------------------------------------------------------------------------------------
// Floating chrome placement
// ---------------------------------------------------------------------------------------------

export type FloatingSide = 'above' | 'below' | 'inside';

export interface FloatingPlacement extends Point {
  readonly side: FloatingSide;
}

/**
 * Toolbar position: centered below the selection, flipped above when there is no room below,
 * and inside the selection's bottom edge when there is room on neither side.
 * `gap` separates it from the selection; `margin` keeps it off the display edges.
 */
export function placeToolbar(
  selection: Rect,
  size: Size,
  bounds: Size,
  gap: number,
  margin: number,
): FloatingPlacement {
  const x = clamp(
    selection.x + selection.width / 2 - size.width / 2,
    margin,
    Math.max(margin, bounds.width - size.width - margin),
  );
  const below = selection.y + selection.height + gap;
  if (below + size.height + margin <= bounds.height) return { x, y: below, side: 'below' };
  const above = selection.y - gap - size.height;
  if (above >= margin) return { x, y: above, side: 'above' };
  const inside = clamp(
    selection.y + selection.height - gap - size.height,
    margin,
    Math.max(margin, bounds.height - size.height - margin),
  );
  return { x, y: inside, side: 'inside' };
}

/**
 * Size chip position: above the selection's top-left corner, or just inside it below the top
 * edge when there is no room above.
 */
export function placeSizeChip(
  selection: Rect,
  size: Size,
  bounds: Size,
  gap: number,
  margin: number,
): FloatingPlacement {
  const x = clamp(selection.x, margin, Math.max(margin, bounds.width - size.width - margin));
  const above = selection.y - gap - size.height;
  if (above >= margin) return { x, y: above, side: 'above' };
  const inside = clamp(selection.y + gap, margin, Math.max(margin, bounds.height - size.height - margin));
  return { x, y: inside, side: 'inside' };
}
