/**
 * Coordinate transforms from desktop input positions to the app's normalized spaces
 * (design.md "坐标系与时间模型"; Requirements 1.5, 4.8, 4.10). Pure functions, no platform APIs.
 *
 * Spaces:
 *   - Desktop: physical pixels in Windows virtual-desktop coordinates. The primary monitor's
 *     top-left is (0, 0); monitors left of or above it have negative coordinates.
 *   - Capture: [0, 1]² over the full captured frame, before crop. The Input_Event_Log stores
 *     positions in this space because the crop can still change after recording.
 *   - Source: [0, 1]² over the cropped Source_Frame. Timeline items, the camera and the
 *     compositor use this space (see model/schema.ts).
 *   - Source pixels: physical pixels of the cropped Source_Frame, origin at its top-left.
 *
 * Values outside [0, 1) are kept as computed (they can be negative or >= 1) and carry
 * `outside: true` (Requirement 4.8).
 *
 * Pixel convention: integer pixel index i maps to i / size, the pixel's top-left corner. The inside
 * test is therefore half-open (0 <= v < 1), so the last pixel column is inside and exactly 1.0 is
 * outside. Drawing a cursor image with its hotspot at this point reproduces how Windows draws the
 * system cursor over pixel i.
 */
import type { Crop } from './model/schema';

export type { Crop } from './model/schema';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A normalized point plus whether it lies outside the unit square of its space. */
export interface LocatedPoint extends Point {
  outside: boolean;
}

/** Window bounds sample from the Input_Event_Log (`type: 'windowRect'`), desktop physical pixels. */
export interface WindowRectEvent {
  /** Source_Time in seconds. */
  t: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---------------------------------------------------------------------------------------------
// Desktop -> Capture
// ---------------------------------------------------------------------------------------------

/**
 * Maps a hook position to capture space.
 *
 * `pos` is in the units the input hook reports, and `dpiScale` converts them to physical pixels
 * (`physical = pos * dpiScale`):
 *   - Pass 1 when the hook already reports physical pixels. This is the expected case on Windows:
 *     the bundled libuiohook copies `MSLLHOOKSTRUCT.pt` unchanged, and Microsoft documents that
 *     field as per-monitor-aware screen coordinates, i.e. physical virtual-desktop pixels
 *     regardless of the calling process's DPI awareness. Task 3.6 must confirm this on a real
 *     150% display (and on a monitor with a negative origin) before relying on it.
 *   - Pass the monitor's scale factor (1.25 for 125%, ...) when the hook reports logical pixels.
 *
 * Limitation: one `dpiScale` per capture source. `captureRect` is already physical, so this is
 * exact for physical input (dpiScale = 1) and for logical input on single-monitor or uniform-DPI
 * setups. With mixed per-monitor scales, logical desktop coordinates are not a uniform scaling of
 * physical ones, so convert logical positions to physical first (for example with Electron's
 * `screen.dipToScreenPoint` in the main process) and pass 1.
 *
 * `captureRect` is the captured area in desktop physical pixels. For a region captured with
 * ddagrab (offsets relative to its monitor), add the monitor's desktop origin first.
 */
export function desktopToCapture(pos: Point, captureRect: Rect, dpiScale: number): LocatedPoint {
  assertPositive(dpiScale, 'dpiScale');
  assertValidRect(captureRect, 'captureRect');
  return located(
    (pos.x * dpiScale - captureRect.x) / captureRect.width,
    (pos.y * dpiScale - captureRect.y) / captureRect.height,
  );
}

// ---------------------------------------------------------------------------------------------
// Capture <-> Source (crop)
// ---------------------------------------------------------------------------------------------

/** Capture space -> Source space. `outside` is recomputed against the cropped frame. */
export function captureToSource(p: Point, crop: Crop): LocatedPoint {
  const span = cropSpan(crop);
  return located((p.x - crop.left) / span.width, (p.y - crop.top) / span.height);
}

/** Source space -> Capture space; inverse of captureToSource. `outside` is recomputed against the captured frame. */
export function sourceToCapture(p: Point, crop: Crop): LocatedPoint {
  const span = cropSpan(crop);
  return located(crop.left + p.x * span.width, crop.top + p.y * span.height);
}

/** Desktop position -> Source space: desktopToCapture followed by captureToSource. */
export function desktopToSource(pos: Point, captureRect: Rect, dpiScale: number, crop: Crop): LocatedPoint {
  return captureToSource(desktopToCapture(pos, captureRect, dpiScale), crop);
}

// ---------------------------------------------------------------------------------------------
// Source <-> Source pixels
// ---------------------------------------------------------------------------------------------

/**
 * Size of the cropped Source_Frame in physical pixels. `sourceFrame` is the captured size before
 * crop (ProjectModel.sourceFrame). The result is not rounded; callers that need whole pixels (for
 * example an ffmpeg crop filter) round it themselves.
 */
export function croppedSize(sourceFrame: Size, crop: Crop): Size {
  const span = cropSpan(crop);
  return { width: sourceFrame.width * span.width, height: sourceFrame.height * span.height };
}

/** Source space -> physical pixels of the cropped Source_Frame. */
export function sourceToPixels(p: Point, sourceFrameSize: Size, crop: Crop): Point {
  const size = croppedSize(sourceFrameSize, crop);
  return { x: p.x * size.width, y: p.y * size.height };
}

/** Physical pixels of the cropped Source_Frame -> Source space; inverse of sourceToPixels. */
export function pixelsToSource(px: Point, sourceFrameSize: Size, crop: Crop): LocatedPoint {
  const size = croppedSize(sourceFrameSize, crop);
  return located(px.x / size.width, px.y / size.height);
}

// ---------------------------------------------------------------------------------------------
// Window capture tracking (Requirement 4.10)
// ---------------------------------------------------------------------------------------------

export interface CaptureOriginTracker {
  /**
   * Records the window bounds from a windowRect event. Returns false and records nothing when the
   * rect has a non-finite value or a non-positive size, so the previous rect stays in effect.
   * Events may arrive out of order; for equal timestamps the last recorded one wins.
   */
  update(event: WindowRectEvent): boolean;
  /** The most recent recorded rect at or before `t`; the initial rect when there is none. */
  rectAt(t: number): Readonly<Rect>;
  /** desktopToCapture against the window rect in effect at `t`. */
  toCapture(pos: Point, t: number, dpiScale: number): LocatedPoint;
}

/**
 * Tracks the captured window's bounds over Source_Time so that input positions stay relative to
 * the window as it moves or resizes during window capture.
 *
 * Positions are normalized against the window rect in effect at the event's time, not the rect at
 * capture start. When the window moves, the cursor therefore stays aligned to the window content.
 * When the window is resized, positions are normalized against the new size too. That matches the
 * video only if the capture stretches the current window content over the whole output frame,
 * which in gfxcapture is `resize_mode=scale` (the output keeps the size the window had at capture
 * start). gfxcapture's default `resize_mode=crop` keeps pixels 1:1 and crops or pads instead, and
 * `scale_aspect` letterboxes; with either of those, positions after a resize would be misaligned.
 *
 * All rects are in desktop physical pixels and must describe exactly the area the capture
 * contains (for example the client area when gfxcapture runs with `capture_border=0`).
 */
export function createCaptureOriginTracker(initialRect: Rect): CaptureOriginTracker {
  assertValidRect(initialRect, 'initialRect');
  const initial = freezeRect(initialRect);
  // Parallel arrays sorted by time; equal times keep insertion order.
  const times: number[] = [];
  const rects: Readonly<Rect>[] = [];

  /** Number of recorded entries with time <= t. */
  function countAtOrBefore(t: number): number {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const time = times[mid];
      if (time !== undefined && time <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function rectAt(t: number): Readonly<Rect> {
    return rects[countAtOrBefore(t) - 1] ?? initial;
  }

  return {
    update(event) {
      const rect = { x: event.x, y: event.y, width: event.w, height: event.h };
      if (!Number.isFinite(event.t) || !isValidRect(rect)) return false;
      const index = countAtOrBefore(event.t);
      times.splice(index, 0, event.t);
      rects.splice(index, 0, freezeRect(rect));
      return true;
    },
    rectAt,
    toCapture(pos, t, dpiScale) {
      return desktopToCapture(pos, rectAt(t), dpiScale);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function located(x: number, y: number): LocatedPoint {
  // NaN fails every comparison, so it counts as outside.
  return { x, y, outside: !(x >= 0 && x < 1 && y >= 0 && y < 1) };
}

/** Fraction of the captured frame that remains after crop, per axis. */
function cropSpan(crop: Crop): Size {
  const width = 1 - crop.left - crop.right;
  const height = 1 - crop.top - crop.bottom;
  if (!(width > 0 && height > 0)) {
    throw new RangeError(`crop leaves an empty frame: ${JSON.stringify(crop)}`);
  }
  return { width, height };
}

function isValidRect(r: Rect): boolean {
  return Number.isFinite(r.x) && Number.isFinite(r.y) && isPositive(r.width) && isPositive(r.height);
}

function isPositive(v: number): boolean {
  return Number.isFinite(v) && v > 0;
}

function assertValidRect(r: Rect, name: string): void {
  if (!isValidRect(r)) {
    throw new RangeError(`${name} must have finite coordinates and a positive size: ${JSON.stringify(r)}`);
  }
}

function assertPositive(v: number, name: string): void {
  if (!isPositive(v)) throw new RangeError(`${name} must be a positive finite number, got ${v}`);
}

function freezeRect(r: Rect): Readonly<Rect> {
  return Object.freeze({ x: r.x, y: r.y, width: r.width, height: r.height });
}
