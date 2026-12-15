/**
 * Camera target layer (task 6.8; Requirements 7.1–7.5, 8.5, 16.3).
 *
 * The camera is solved by a deterministic forward sweep over Source_Time at a fixed step (the
 * trajectory module, task 6.9). At every step the sweep:
 *   1. classifies the time with `classifyTime`: idle, inside a Zoom_Segment, or in a chain gap
 *      between two segments that are close enough to chain (Requirement 8.5);
 *   2. calls `stepTarget` with the previous `TargetState` and the ACTUAL viewport of the previous
 *      step, which returns the hold target: where the camera wants to settle at this time;
 *   3. eases the scale for enter/exit transitions and moves the center with the spring.
 * This module owns steps 1 and 2. It knows nothing about easing, springs or step size, and
 * `stepTarget` is a pure function of its arguments, so the sweep order alone makes the camera
 * deterministic (Requirement 7.9).
 *
 * Target rules:
 *   - Idle (Requirement 7.2): base scale and the frame center. The base scale is 1, or the portrait
 *     fill scale (Requirement 16.3), in which case cy stays 0.5 and cx follows the cursor
 *     horizontally with the dead-zone rule below (horizontal axis only).
 *   - Entering a segment (the state's regionKey changes to its id): 'follow' aims at the cursor,
 *     ignoring the dead zone; 'fixed' aims at the segment focus (Requirement 7.5).
 *   - Inside a 'follow' segment (Requirements 7.3, 7.4): the aim holds while the cursor is inside
 *     the Dead_Zone of the current viewport and jumps to the cursor when it leaves. The spring in
 *     the trajectory module turns that jump into smooth motion. The aim also holds while the cursor
 *     is outside the recording area.
 *   - Inside a 'fixed' segment: the segment focus at every step.
 *   - Chain gap: the entry target of the NEXT segment, without entering it, so the entry rule
 *     still fires at `next.start`. The trajectory module interpolates prev → next across the gap.
 *
 * Every returned target is clamped with `clampViewport`, so the target itself never asks for a
 * view outside the zoomable area (Requirement 7.6). The state keeps the unclamped aim point.
 *
 * Positions are normalized SOURCE space (the cropped Source_Frame), like `Viewport`. Callers
 * convert cursor positions from capture space before calling.
 */
import { clampViewport, visibleSourceRect, type Layout, type Point, type ZoomMode } from '../layout';
import type { CameraFollow, DeepReadonly, ZoomSegment } from '../model';
import type { Viewport } from './types';

/** Two segments whose gap (next.start − prev.end) is at most this many seconds chain (Requirement 8.5). */
export const CHAIN_GAP_SECONDS = 1.0;

/** Largest zoom factor a segment can ask for; matches the ZoomSegment schema maximum. */
export const MAX_ZOOM_SCALE = 5;

/** Absorbs float error in gap arithmetic, e.g. 4.4 − 3.4 = 1.0000000000000004. */
const CHAIN_GAP_EPS = 1e-9;

/**
 * The source must be wider than the canvas by more than this relative margin for portrait fill to
 * apply. Keeps the even-pixel rounding of 'original' canvases (well below 1%) from triggering it.
 */
const PORTRAIT_FILL_ASPECT_TOLERANCE = 0.01;

const CENTER: Readonly<Point> = Object.freeze({ x: 0.5, y: 0.5 });

type Segment = DeepReadonly<ZoomSegment>;

/** What phase of the zoom timeline a Source_Time is in. */
export type CameraRegion =
  /** Not in a segment and not in a chain gap. */
  | { kind: 'idle' }
  /** Inside `segment`, i.e. t in [start, end). `index` is its position in the segment list. */
  | { kind: 'segment'; segment: Segment; index: number }
  /** In [prev.end, next.start) where the gap is at most CHAIN_GAP_SECONDS. next = prevIndex + 1. */
  | { kind: 'chainGap'; prev: Segment; next: Segment; prevIndex: number };

const IDLE: CameraRegion = Object.freeze({ kind: 'idle' });

function chains(prev: Pick<Segment, 'end'>, next: Pick<Segment, 'start'>): boolean {
  return next.start - prev.end <= CHAIN_GAP_SECONDS + CHAIN_GAP_EPS;
}

/**
 * Classifies a Source_Time in O(log n).
 *
 * @param segments Sorted by start and non-overlapping (touching allowed), as stored in the project.
 *   Where two segments touch, the boundary belongs to the later one (segments are half-open).
 */
export function classifyTime(t: number, segments: readonly Segment[]): CameraRegion {
  if (Number.isNaN(t)) return IDLE;
  // lo = number of segments with start <= t.
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid]!.start <= t) lo = mid + 1;
    else hi = mid;
  }
  const index = lo - 1;
  const segment = segments[index];
  if (segment === undefined) return IDLE;
  if (t < segment.end) return { kind: 'segment', segment, index };
  const next = segments[index + 1];
  if (next !== undefined && chains(segment, next)) return { kind: 'chainGap', prev: segment, next, prevIndex: index };
  return IDLE;
}

/** Whether segment `index` chains with the one before it (gap ≤ CHAIN_GAP_SECONDS). False out of range. */
export function isChainedWithPrev(segments: readonly Segment[], index: number): boolean {
  const prev = segments[index - 1];
  const current = segments[index];
  return prev !== undefined && current !== undefined && chains(prev, current);
}

/** Whether segment `index` chains with the one after it (gap ≤ CHAIN_GAP_SECONDS). False out of range. */
export function isChainedWithNext(segments: readonly Segment[], index: number): boolean {
  return isChainedWithPrev(segments, index + 1);
}

/** Smoothed cursor sample in normalized source space. */
export interface CursorSample {
  x: number;
  y: number;
  /** The cursor is outside the recording area (Requirement 4.8). */
  outside: boolean;
}

/** Per-step target state. The dead zone makes the target stateful, so the sweep folds over it. */
export interface TargetState {
  /** Aim point in normalized source space, before clamping. */
  cx: number;
  cy: number;
  /** Id of the segment whose aim this state holds; null when idle or in a chain gap. */
  regionKey: string | null;
}

export interface TargetInputs {
  /** Source_Time of this step. Not read by the target rules; carried for the sweep's convenience. */
  t: number;
  /** `classifyTime(t, segments)`. */
  region: CameraRegion;
  /** Smoothed cursor at t, in source space. */
  cursor: Readonly<CursorSample>;
  /** The actual (clamped) camera viewport of the previous step; the Dead_Zone is relative to it. */
  currentViewport: Readonly<Viewport>;
  follow: DeepReadonly<Pick<CameraFollow, 'deadZone'>>;
  layout: DeepReadonly<Layout>;
  zoomMode: ZoomMode;
  /** `portraitFillScale(layout, follow.portraitFill, zoomMode)`; 1 when portrait fill does not apply. */
  portraitFillScale: number;
}

export interface TargetStep {
  state: TargetState;
  /** Hold target, already clamped for `zoomMode`. Scale ≥ 1. */
  target: Viewport;
}

/** State before the first step: idle, aiming at the frame center. */
export function initialTargetState(): TargetState {
  return { cx: CENTER.x, cy: CENTER.y, regionKey: null };
}

/**
 * Scale that makes the Content_Rect fill the Canvas height when portrait fill is on and the source
 * is wider than the Canvas (Requirement 16.3); 1 otherwise.
 *
 * Portrait fill only applies in 'whole' zoom mode: in 'content' mode the picture can't grow past
 * Content_Rect, so there is nothing to fill and this returns 1. The result zooms the whole scene,
 * so the visible window is exactly the Content_Rect height and keeps the Canvas aspect ratio.
 */
export function portraitFillScale(layout: DeepReadonly<Layout>, enabled: boolean, mode: ZoomMode): number {
  if (!enabled || mode !== 'whole') return 1;
  const canvasAspect = layout.canvas.width / layout.canvas.height;
  if (!(layout.sourceAspect > canvasAspect * (1 + PORTRAIT_FILL_ASPECT_TOLERANCE))) return 1;
  const fill = layout.canvas.height / layout.contentRect.h;
  return Number.isFinite(fill) ? Math.max(1, fill) : 1;
}

/**
 * Hold scale inside a segment: base × segment scale, capped at max(base, MAX_ZOOM_SCALE).
 * `baseScale` is the idle scale (1, or the portrait fill scale).
 */
export function segmentTargetScale(segment: Pick<Segment, 'scale'>, baseScale: number): number {
  return Math.min(baseScale * segment.scale, Math.max(baseScale, MAX_ZOOM_SCALE));
}

/**
 * Whether the cursor is inside each axis of the Dead_Zone: the central part of the visible source
 * rect whose width and height are `deadZone` times the visible width and height. The comparison is
 * strict, so deadZone 0 never contains the cursor.
 */
function deadZoneAxes(
  cursor: Readonly<Point>,
  viewport: Readonly<Viewport>,
  deadZone: number,
  layout: DeepReadonly<Layout>,
  mode: ZoomMode,
): { x: boolean; y: boolean } {
  const dz = Number.isFinite(deadZone) ? Math.min(Math.max(deadZone, 0), 1) : 0;
  const view = visibleSourceRect(viewport, layout, mode);
  // The visible rect is centered on (cx, cy) in both zoom modes; use the exact center.
  return {
    x: Math.abs(cursor.x - viewport.cx) < (dz * view.w) / 2,
    y: Math.abs(cursor.y - viewport.cy) < (dz * view.h) / 2,
  };
}

/** Whether the cursor lies inside the Dead_Zone of `viewport` (Requirement 7.4). */
export function inDeadZone(
  cursor: Readonly<Point>,
  viewport: Readonly<Viewport>,
  deadZone: number,
  layout: DeepReadonly<Layout>,
  mode: ZoomMode,
): boolean {
  const axes = deadZoneAxes(cursor, viewport, deadZone, layout, mode);
  return axes.x && axes.y;
}

/** The cursor position when it can be aimed at: inside the recording area and finite. */
function aimableCursor(cursor: Readonly<CursorSample>): Point | null {
  if (cursor.outside || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return null;
  return { x: cursor.x, y: cursor.y };
}

/** The segment focus, or the frame center if a malformed 'fixed' segment has none. */
function focusOf(segment: Segment): Point {
  return segment.focus === undefined ? { ...CENTER } : { x: segment.focus.x, y: segment.focus.y };
}

/** Aim when entering `segment`: the cursor ('follow') or the focus ('fixed'). */
function entryAim(segment: Segment, cursor: Point | null, held: Point): Point {
  if (segment.focusMode === 'fixed') return focusOf(segment);
  return cursor ?? held;
}

/**
 * Advances the target by one sweep step. Pure: same arguments, same result; nothing is mutated.
 *
 * Portrait fill only applies in 'whole' mode; in 'content' mode `portraitFillScale` is ignored.
 */
export function stepTarget(prev: Readonly<TargetState>, inp: Readonly<TargetInputs>): TargetStep {
  const { region, layout, zoomMode, currentViewport } = inp;
  const pfs = inp.portraitFillScale;
  const baseScale = zoomMode === 'whole' && Number.isFinite(pfs) && pfs > 1 ? pfs : 1;
  const cursor = aimableCursor(inp.cursor);
  const held: Point = { x: prev.cx, y: prev.cy };
  const deadZone = inp.follow.deadZone;

  let aim: Point;
  let scale: number;
  let regionKey: string | null;

  switch (region.kind) {
    case 'idle': {
      regionKey = null;
      scale = baseScale;
      if (baseScale > 1) {
        // Portrait fill: follow horizontally. On leaving a segment, start from where the camera is.
        let cx = prev.regionKey !== null ? currentViewport.cx : prev.cx;
        if (cursor !== null && !deadZoneAxes(cursor, currentViewport, deadZone, layout, zoomMode).x) cx = cursor.x;
        aim = { x: cx, y: CENTER.y };
      } else {
        aim = { ...CENTER };
      }
      break;
    }
    case 'segment': {
      const segment = region.segment;
      regionKey = segment.id;
      scale = segmentTargetScale(segment, baseScale);
      if (prev.regionKey !== segment.id) aim = entryAim(segment, cursor, held);
      else if (segment.focusMode === 'fixed') aim = focusOf(segment);
      else if (cursor !== null && !inDeadZone(cursor, currentViewport, deadZone, layout, zoomMode)) aim = cursor;
      else aim = held;
      break;
    }
    case 'chainGap': {
      regionKey = null;
      scale = segmentTargetScale(region.next, baseScale);
      aim = entryAim(region.next, cursor, held);
      break;
    }
  }

  return {
    state: { cx: aim.x, cy: aim.y, regionKey },
    target: clampViewport({ cx: aim.x, cy: aim.y, scale }, layout, zoomMode),
  };
}
