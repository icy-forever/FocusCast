/**
 * Auto_Zoom_Generator (Requirement 6): turns left-button clicks from the Input_Event_Log into
 * automatic Zoom_Segments. Pure and deterministic; inputs are never mutated.
 *
 * Coordinate space: `generateAutoZoom` expects clicks in the cropped Source_Frame, with `outside`
 * set relative to that cropped frame. InputEvent coordinates are in capture space (crop not
 * applied), so callers convert the clicks returned by `clicksFromEvents` first (see
 * `src/domain/coords.ts`). That way clicks in a cropped-away area are ignored like clicks outside
 * the recorded area (Requirement 6.6).
 *
 * Pipeline:
 *   1. Disabled → no segments (6.9).
 *   2. Drop `outside` clicks (6.6) and clicks whose time is not within [0, duration]; sort by time.
 *   3. Collapse double and triple clicks into one click at the time of the first (6.6).
 *   4. Group clicks whose gap to the previous click is ≤ mergeGap (6.2).
 *   5. One segment per group: [first - preRoll, last + postRoll] clamped to [0, duration] (6.3),
 *      zoom `defaultScale`, focus mode 'follow', origin 'auto' (6.1, 6.4).
 *   6. Merge segments that overlap after the extension; touching segments stay separate (6.5).
 *   7. Lengthen segments shorter than MIN_ZOOM_SEGMENT_SECONDS into free time, or drop them.
 *
 * The result is sorted by start, non-overlapping, within [0, duration], every segment is at least
 * MIN_ZOOM_SEGMENT_SECONDS long, and it passes `parseProject`'s zoom segment checks.
 *
 * `regenerateAutoZoom` ("重新生成自动缩放", Requirements 6.7, 6.8) replaces the auto segments of a
 * zoom track: manual segments are kept unchanged, fresh auto segments have the manual intervals
 * cut out of them, and pieces shorter than MIN_ZOOM_SEGMENT_SECONDS are dropped.
 */
import type { InputEvent } from './input/events';
import { MIN_ZOOM_SEGMENT_SECONDS, type AutoZoomParams, type ZoomSegment } from './model';
import { deepClone } from './util/clone';

/** A left-button press. */
export interface Click {
  /** Source_Time in seconds. */
  t: number;
  /** Position, normalized to the cropped Source_Frame when passed to `generateAutoZoom`. */
  x: number;
  y: number;
  /** Outside the (cropped) recorded area. Such clicks never produce a zoom. */
  outside: boolean;
}

export interface AutoZoomOptions {
  /** Prefix of generated ids (default 'auto'). Ids look like `auto_9500`: prefix + start in ms. */
  idPrefix?: string;
}

export interface RegenerateAutoZoomOptions extends AutoZoomOptions {
  /**
   * Ids used by other items of the project (other tracks). New auto segments never take them, so
   * ids stay unique across the project. Ids of the auto segments being replaced may be reused
   * even when listed here, which lets callers pass every id of the project and keeps regeneration
   * idempotent. That is safe because a valid project never shares an id between two items.
   */
  reservedIds?: ReadonlySet<string>;
}

/** Max time between consecutive clicks of a double or triple click, in seconds. */
export const MULTI_CLICK_WINDOW_SECONDS = 0.5;

/** Max distance between consecutive clicks of a double or triple click (normalized coordinates). */
export const MULTI_CLICK_MAX_DISTANCE = 0.02;

/**
 * Max clicks collapsed into one (a triple click). A further quick click at the same spot starts a
 * new multi-click, so rapidly clicking a button many times still extends the zoom to the last one.
 */
export const MULTI_CLICK_MAX_COUNT = 3;

/** Same tolerance as the project schema's cross-field checks. */
const EPS = 1e-9;

interface Span {
  start: number;
  end: number;
}

/** Left-button presses from an Input_Event_Log, in log order and in capture space. */
export function clicksFromEvents(events: readonly InputEvent[]): Click[] {
  const clicks: Click[] = [];
  for (const event of events) {
    if (event.type === 'down' && event.button === 'left') {
      clicks.push({ t: event.t, x: event.x, y: event.y, outside: event.outside });
    }
  }
  return clicks;
}

/**
 * Generates automatic Zoom_Segments from clicks (see the module comment for the rules).
 *
 * @param clicks   Left-button presses in the cropped Source_Frame, in any order.
 * @param params   Auto zoom settings; expected to satisfy AutoZoomParamsSchema.
 * @param duration Total Source_Time length of the recording in seconds.
 */
export function generateAutoZoom(
  clicks: readonly Readonly<Click>[],
  params: Readonly<AutoZoomParams>,
  duration: number,
  opts: AutoZoomOptions = {},
): ZoomSegment[] {
  if (!params.enabled || !Number.isFinite(duration) || duration <= 0) return [];

  const pressTimes = collapseMultiClicks(usableClicks(clicks, duration));
  const extended = groupClickTimes(pressTimes, params.mergeGap).map((group) => ({
    start: Math.max(0, group.start - params.preRoll),
    end: Math.min(duration, group.end + params.postRoll),
  }));
  const spans = enforceMinLength(mergeOverlapping(extended), duration);

  const prefix = opts.idPrefix ?? 'auto';
  const usedIds = new Set<string>();
  return spans.map((span) => ({
    id: claimId(`${prefix}_${Math.round(span.start * 1000)}`, usedIds),
    start: span.start,
    end: span.end,
    scale: params.defaultScale,
    focusMode: 'follow',
    enter: params.enter,
    exit: params.exit,
    easing: params.easing,
    origin: 'auto',
  }));
}

/**
 * "重新生成自动缩放" (Requirements 6.7, 6.8, consistent with 6.9):
 *   1. Every segment with origin 'manual' is kept with all its values and its id.
 *   2. Every other segment of `existing` is discarded; new auto segments come from
 *      `generateAutoZoom` (none when auto zoom is disabled).
 *   3. The manual intervals are cut out of each new auto segment. A segment may split into two or
 *      more pieces; each piece keeps the segment's zoom, focus mode, transitions and easing.
 *   4. Pieces shorter than MIN_ZOOM_SEGMENT_SECONDS are dropped. Kept pieces may touch manual
 *      segments.
 *   5. Pieces get ids `${idPrefix}_${start in ms}`, with a `_2`, `_3`, ... suffix when the id is
 *      taken by a manual segment, `opts.reservedIds` or an earlier piece.
 *
 * Returns a new array sorted by start (ties by end); manual segments are deep copies. When the
 * manual segments of `existing` are valid (sorted, non-overlapping, at least 0.5 s), the result is
 * non-overlapping and passes `parseProject`. Inputs are never mutated.
 */
export function regenerateAutoZoom(
  existing: readonly Readonly<ZoomSegment>[],
  clicks: readonly Readonly<Click>[],
  params: Readonly<AutoZoomParams>,
  duration: number,
  opts: RegenerateAutoZoomOptions = {},
): ZoomSegment[] {
  const manual = existing.filter((s) => s.origin === 'manual').map((s): ZoomSegment => deepClone(s));
  const holes = manual
    .filter((s) => s.end > s.start)
    .map((s): Span => ({ start: s.start, end: s.end }))
    .sort((a, b) => a.start - b.start);

  const replacedIds = new Set(existing.filter((s) => s.origin !== 'manual').map((s) => s.id));
  const usedIds = new Set(manual.map((s) => s.id));
  for (const id of opts.reservedIds ?? []) if (!replacedIds.has(id)) usedIds.add(id);

  const prefix = opts.idPrefix ?? 'auto';
  const pieces: ZoomSegment[] = [];
  for (const segment of generateAutoZoom(clicks, params, duration)) {
    for (const piece of subtractSpans(segment, holes)) {
      if (piece.end - piece.start < MIN_ZOOM_SEGMENT_SECONDS - EPS) continue;
      const id = claimId(`${prefix}_${Math.round(piece.start * 1000)}`, usedIds);
      pieces.push({ ...segment, id, start: piece.start, end: piece.end });
    }
  }

  return [...manual, ...pieces].sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Parts of `span` not covered by any hole. Holes are sorted by start, have positive length and
 * may overlap each other. Piece boundaries are copied from the holes, so pieces touch them exactly.
 */
function subtractSpans(span: Readonly<Span>, holes: readonly Span[]): Span[] {
  const pieces: Span[] = [];
  let cursor = span.start;
  for (const hole of holes) {
    if (hole.start >= span.end) break;
    if (hole.end <= cursor) continue;
    if (hole.start > cursor) pieces.push({ start: cursor, end: hole.start });
    cursor = hole.end;
  }
  if (cursor < span.end) pieces.push({ start: cursor, end: span.end });
  return pieces;
}

/** Inside clicks within [0, duration], sorted by time (stable). NaN times are dropped. */
function usableClicks(clicks: readonly Readonly<Click>[], duration: number): Readonly<Click>[] {
  return clicks.filter((c) => !c.outside && c.t >= 0 && c.t <= duration).sort((a, b) => a.t - b.t);
}

/**
 * Times of the clicks that remain after collapsing double and triple clicks. A click joins the
 * current multi-click when it is within MULTI_CLICK_WINDOW_SECONDS and MULTI_CLICK_MAX_DISTANCE of
 * the multi-click's previous click and the multi-click has fewer than MULTI_CLICK_MAX_COUNT
 * clicks. A multi-click counts as one click at the time of its first click.
 */
function collapseMultiClicks(sorted: readonly Readonly<Click>[]): number[] {
  const times: number[] = [];
  let previous: Readonly<Click> | undefined;
  let count = 0;
  for (const click of sorted) {
    if (previous !== undefined && count < MULTI_CLICK_MAX_COUNT && isRepeatClick(previous, click)) {
      count += 1;
    } else {
      times.push(click.t);
      count = 1;
    }
    previous = click;
  }
  return times;
}

function isRepeatClick(previous: Readonly<Click>, next: Readonly<Click>): boolean {
  return (
    next.t - previous.t <= MULTI_CLICK_WINDOW_SECONDS &&
    Math.hypot(next.x - previous.x, next.y - previous.y) <= MULTI_CLICK_MAX_DISTANCE
  );
}

/** Groups sorted click times; each span runs from the group's first to its last click. */
function groupClickTimes(times: readonly number[], mergeGap: number): Span[] {
  const groups: Span[] = [];
  for (const t of times) {
    const current = groups.at(-1);
    // A decimal gap exactly at the configured threshold can round slightly above it
    // after timestamp subtraction (like 4.4 - 1.9). Keep inclusive grouping stable.
    if (current !== undefined && t - current.end <= mergeGap + EPS) current.end = t;
    else groups.push({ start: t, end: t });
  }
  return groups;
}

/** Unions spans (sorted by start) that overlap. Touching spans (start === previous end) stay apart. */
function mergeOverlapping(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous !== undefined && span.start < previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ start: span.start, end: span.end });
  }
  return merged;
}

/**
 * Lengthens spans shorter than MIN_ZOOM_SEGMENT_SECONDS: first the end, up to the next span or
 * the recording end, then the start, down to the previous kept span or 0. Spans that still do not
 * reach the minimum are dropped. Input spans are sorted and non-overlapping; so is the output.
 */
function enforceMinLength(spans: readonly Span[], duration: number): Span[] {
  const kept: Span[] = [];
  spans.forEach((span, i) => {
    let { start, end } = span;
    if (end - start < MIN_ZOOM_SEGMENT_SECONDS) {
      const rightLimit = spans[i + 1]?.start ?? duration;
      const leftLimit = kept.at(-1)?.end ?? 0;
      end = Math.max(end, Math.min(rightLimit, start + MIN_ZOOM_SEGMENT_SECONDS));
      start = Math.min(start, Math.max(leftLimit, end - MIN_ZOOM_SEGMENT_SECONDS));
      if (end - start < MIN_ZOOM_SEGMENT_SECONDS - EPS) return;
    }
    kept.push({ start, end });
  });
  return kept;
}

/**
 * Returns `base`, or `base_2`, `base_3`, ... if already used, and marks it used. Generated segments
 * start at least 0.5 s apart, so they never collide with each other; collisions come from ids
 * that are already taken (manual segments and reserved ids in `regenerateAutoZoom`).
 */
function claimId(base: string, used: Set<string>): string {
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
  used.add(id);
  return id;
}
