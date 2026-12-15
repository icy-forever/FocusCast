/**
 * Time_Mapper: converts between Source_Time and Output_Time (Requirements 20.4, 20.5, 20.6, 21.2).
 *
 * `createTimeMapper` compiles a project's Cut_Ranges and Speed_Ranges into an immutable
 * piecewise-linear map. Conventions:
 *   - Every range is clamped to [0, duration]; empty ranges and ranges with NaN bounds (or a
 *     non-finite / non-positive speed) are ignored.
 *   - Cuts are half-open `[start, end)`: `start` is removed and `end` is kept. Overlapping or
 *     touching cuts are merged. Source time `duration` is never cut and maps to `totalOutput()`.
 *   - A cut wins over a speed range (Requirement 20.4): cut time is removed whatever its speed.
 *   - Speed ranges are half-open too. Overlapping speed ranges are invalid project data (the
 *     schema rejects them); if given anyway, the range that starts first keeps the overlap.
 *   - Kept time between two cuts (or between 0 and a cut) whose output length is below
 *     MIN_KEPT_OUTPUT_SECONDS is absorbed into the cut: such a sliver cannot be told apart from the
 *     cut boundary in Output_Time, so keeping it would break the round trip.
 *   - Each kept piece has output length `(sourceEnd - sourceStart) / speed`. The map is linear in
 *     each piece, increasing over kept time and continuous in Output_Time (cuts are jumps in
 *     Source_Time only).
 *   - `toSource` on an output time exactly at a cut boundary returns the source time just after
 *     the cut (the kept cut `end`).
 *   - Out-of-range times are clamped to [0, duration] / [0, totalOutput()]. NaN throws.
 *
 * Construction is O(n log n) in the number of ranges; lookups are O(log n).
 */
import type { CutRange, SpeedRange } from './model';

/** Output length (seconds) below which kept time before a cut is absorbed into that cut. */
export const MIN_KEPT_OUTPUT_SECONDS = 1e-9;

/** Cut input. `id` is optional so callers can map ad-hoc ranges; model CutRanges fit as is. */
export type CutInput = Readonly<Pick<CutRange, 'start' | 'end'>> & { readonly id?: string };

/** Speed input; model SpeedRanges fit as is. */
export type SpeedInput = Readonly<Pick<SpeedRange, 'start' | 'end' | 'speed'>>;

/**
 * A stretch of kept Source_Time played at one speed. Pieces are ordered, never overlap, cover all
 * kept time, and are contiguous in Output_Time (`outputEnd` equals the next `outputStart`). The
 * source interval is `[sourceStart, sourceEnd)`, except that the final piece also owns `duration`.
 */
export interface TimePiece {
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly outputStart: number;
  readonly outputEnd: number;
  readonly speed: number;
}

/** A merged cut and where it sits on the output timeline (cut marker, Requirement 20.10). */
export interface CutMarker {
  /** Output_Time at which the removed source time used to be. */
  readonly outputTime: number;
  /** Removed source interval `[sourceStart, sourceEnd)` after merging and clamping. */
  readonly sourceStart: number;
  readonly sourceEnd: number;
  /** Ids of the input cuts merged into this marker, in start order (input cuts without id are omitted). */
  readonly cutIds: readonly string[];
}

export interface TimeMapper {
  /** Source_Time length the mapper was built for. */
  readonly duration: number;
  /** Output_Time of `sourceT`, or null if `sourceT` lies inside a cut. */
  toOutput(sourceT: number): number | null;
  /** Source_Time shown at `outputT`. Never returns a time inside a cut. */
  toSource(outputT: number): number;
  /** Output length of the whole edit. */
  totalOutput(): number;
  /** Whether `sourceT` is removed by a cut. Always equals `toOutput(sourceT) === null`. */
  isCut(sourceT: number): boolean;
  /** Playback speed at `sourceT` from the speed ranges (1 outside them). Ignores cuts. */
  speedAt(sourceT: number): number;
  /** Kept pieces in order. */
  pieces(): readonly TimePiece[];
  /** Merged cuts in order. */
  cuts(): readonly CutMarker[];
  /** `cuts().map(c => c.outputTime)`: output positions of the cut markers, non-decreasing. */
  cutBoundariesOutput(): readonly number[];
  /** The cut marker nearest to `outputT` within `tolerance` seconds (ties go to the earlier one), or null. */
  cutAt(outputT: number, tolerance?: number): CutMarker | null;
}

interface SpeedSpan {
  start: number;
  end: number;
  speed: number;
}

interface CutSpan {
  start: number;
  end: number;
  ids: string[];
}

export function createTimeMapper(
  duration: number,
  cuts: readonly CutInput[],
  speeds: readonly SpeedInput[],
): TimeMapper {
  if (!Number.isFinite(duration) || duration < 0) {
    throw new RangeError(`duration must be a finite number >= 0, got ${duration}`);
  }

  const speedSpans = normalizeSpeeds(speeds, duration);
  const split = createSpeedSplitter(speedSpans);

  // Walk the kept gaps between merged cuts, splitting each gap by speed. `pieceIndex` is the index
  // of the first piece after the cut.
  const spans: SpeedSpan[] = [];
  const cutSpans: (CutSpan & { pieceIndex: number })[] = [];
  let cursor = 0;
  for (const cut of mergeCuts(cuts, duration)) {
    const gap = cut.start > cursor ? split(cursor, cut.start) : [];
    const prev = cutSpans.at(-1);
    if (gap.length > 0 && outputLength(gap) < MIN_KEPT_OUTPUT_SECONDS) {
      if (prev !== undefined) {
        prev.end = cut.end;
        prev.ids.push(...cut.ids);
      } else {
        cutSpans.push({ start: 0, end: cut.end, ids: cut.ids, pieceIndex: 0 });
      }
    } else {
      spans.push(...gap);
      cutSpans.push({ ...cut, pieceIndex: spans.length });
    }
    cursor = cut.end;
  }
  if (duration > cursor) spans.push(...split(cursor, duration));

  // Output positions from one compensated (Neumaier) running sum, so drift stays at ~1 ulp of the
  // total instead of growing with the number of pieces.
  const outputStarts: number[] = [];
  let sum = 0;
  let compensation = 0;
  for (const span of spans) {
    outputStarts.push(Math.max(outputStarts.at(-1) ?? 0, sum + compensation));
    const x = (span.end - span.start) / span.speed;
    const next = sum + x;
    compensation += Math.abs(sum) >= Math.abs(x) ? sum - next + x : x - next + sum;
    sum = next;
  }
  const total = spans.length === 0 ? 0 : Math.max(outputStarts.at(-1) ?? 0, sum + compensation);

  const pieces: readonly TimePiece[] = Object.freeze(
    spans.map((span, i) =>
      Object.freeze({
        sourceStart: span.start,
        sourceEnd: span.end,
        outputStart: outputStarts[i] ?? total,
        outputEnd: outputStarts[i + 1] ?? total,
        speed: span.speed,
      }),
    ),
  );

  const markers: readonly CutMarker[] = Object.freeze(
    cutSpans.map((c) =>
      Object.freeze({
        outputTime: outputStarts[c.pieceIndex] ?? total,
        sourceStart: c.start,
        sourceEnd: c.end,
        cutIds: Object.freeze([...c.ids]),
      }),
    ),
  );
  const markerTimes: readonly number[] = Object.freeze(markers.map((m) => m.outputTime));

  // Upper bounds that keep a piece followed by a cut from reaching the cut: `toOutput` stays
  // strictly below the cut's output time (which `toSource` maps past the cut), and `toSource`
  // stays strictly below the cut start (which is removed).
  const outputHi: number[] = [];
  const sourceHi: number[] = [];
  let nextCut = 0;
  pieces.forEach((piece, i) => {
    while ((cutSpans[nextCut]?.pieceIndex ?? Infinity) <= i) nextCut++;
    const cut = cutSpans[nextCut];
    const cutOutput = markerTimes[nextCut];
    if (cut === undefined || cutOutput === undefined) {
      outputHi.push(piece.outputEnd);
      sourceHi.push(piece.sourceEnd);
    } else {
      outputHi.push(Math.min(piece.outputEnd, justBelow(cutOutput)));
      sourceHi.push(
        cut.pieceIndex === i + 1 ? Math.max(piece.sourceStart, justBelow(piece.sourceEnd)) : piece.sourceEnd,
      );
    }
  });

  const sourceStarts = pieces.map((p) => p.sourceStart);
  const cutStarts = cutSpans.map((c) => c.start);
  const speedStarts = speedSpans.map((s) => s.start);
  const clampSource = (t: number): number => clamp(requireNumber(t, 'sourceT'), 0, duration);

  const isCut = (sourceT: number): boolean => {
    const t = clampSource(sourceT);
    const cut = cutSpans[lastAtOrBelow(cutStarts, t)];
    return cut !== undefined && t < cut.end;
  };

  const mapper: TimeMapper = {
    duration,

    toOutput(sourceT) {
      const t = clampSource(sourceT);
      if (t >= duration) return total;
      const i = lastAtOrBelow(sourceStarts, t);
      const piece = pieces[i];
      const hi = outputHi[i];
      if (piece === undefined || hi === undefined || t >= piece.sourceEnd) return null;
      const raw = piece.outputStart + (t - piece.sourceStart) / piece.speed;
      return Math.min(Math.max(raw, piece.outputStart), hi);
    },

    toSource(outputT) {
      const o = clamp(requireNumber(outputT, 'outputT'), 0, total);
      if (o >= total) return duration;
      const i = lastAtOrBelow(outputStarts, o);
      const piece = pieces[i];
      const hi = sourceHi[i];
      if (piece === undefined || hi === undefined) return duration;
      const raw = piece.sourceStart + (o - piece.outputStart) * piece.speed;
      return Math.min(Math.max(raw, piece.sourceStart), hi);
    },

    totalOutput: () => total,

    isCut,

    speedAt(sourceT) {
      const t = clampSource(sourceT);
      const span = speedSpans[lastAtOrBelow(speedStarts, t)];
      return span !== undefined && t < span.end ? span.speed : 1;
    },

    pieces: () => pieces,
    cuts: () => markers,
    cutBoundariesOutput: () => markerTimes,

    cutAt(outputT, tolerance = 0) {
      const o = requireNumber(outputT, 'outputT');
      const tol = requireNumber(tolerance, 'tolerance');
      const after = lastAtOrBelow(markerTimes, o) + 1;
      let best: CutMarker | null = null;
      let bestDistance = Infinity;
      for (const i of [after - 1, after]) {
        const marker = markers[i];
        if (marker === undefined) continue;
        const distance = Math.abs(marker.outputTime - o);
        if (distance <= tol && distance < bestDistance) {
          best = marker;
          bestDistance = distance;
        }
      }
      return best;
    },
  };
  return Object.freeze(mapper);
}

// ---------------------------------------------------------------------------------------------
// Construction helpers
// ---------------------------------------------------------------------------------------------

/** Clamped, sorted, merged cuts. Touching cuts merge, so merged cuts are separated by kept time. */
function mergeCuts(cuts: readonly CutInput[], duration: number): CutSpan[] {
  const spans: { start: number; end: number; id: string | undefined }[] = [];
  for (const cut of cuts) {
    const span = clampSpan(cut.start, cut.end, duration);
    if (span !== null) spans.push({ ...span, id: cut.id });
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: CutSpan[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last !== undefined && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      if (span.id !== undefined) last.ids.push(span.id);
    } else {
      merged.push({ start: span.start, end: span.end, ids: span.id === undefined ? [] : [span.id] });
    }
  }
  return merged;
}

/** Clamped, sorted, non-overlapping speed spans. */
function normalizeSpeeds(speeds: readonly SpeedInput[], duration: number): SpeedSpan[] {
  const spans: SpeedSpan[] = [];
  for (const range of speeds) {
    if (!Number.isFinite(range.speed) || range.speed <= 0) continue;
    const span = clampSpan(range.start, range.end, duration);
    if (span !== null) spans.push({ ...span, speed: range.speed });
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end || a.speed - b.speed);

  const out: SpeedSpan[] = [];
  let prevEnd = 0;
  for (const span of spans) {
    const start = Math.max(span.start, prevEnd);
    if (start < span.end) {
      out.push({ start, end: span.end, speed: span.speed });
      prevEnd = span.end;
    }
  }
  return out;
}

/**
 * Returns a function that splits a source interval into contiguous parts by speed (1 outside the
 * speed spans), merging neighbours with equal speed. Calls must come in increasing time order.
 */
function createSpeedSplitter(spans: readonly SpeedSpan[]): (start: number, end: number) => SpeedSpan[] {
  let index = 0;
  return (start, end) => {
    const parts: SpeedSpan[] = [];
    const push = (from: number, to: number, speed: number): void => {
      const last = parts.at(-1);
      if (last !== undefined && last.speed === speed) last.end = to;
      else parts.push({ start: from, end: to, speed });
    };
    let cursor = start;
    while (cursor < end) {
      let span = spans[index];
      while (span !== undefined && span.end <= cursor) span = spans[++index];
      if (span === undefined || span.start >= end) {
        push(cursor, end, 1);
        break;
      }
      if (span.start > cursor) {
        push(cursor, span.start, 1);
        cursor = span.start;
      }
      const stop = Math.min(span.end, end);
      push(cursor, stop, span.speed);
      cursor = stop;
    }
    return parts;
  };
}

function outputLength(parts: readonly SpeedSpan[]): number {
  return parts.reduce((acc, p) => acc + (p.end - p.start) / p.speed, 0);
}

function clampSpan(start: number, end: number, duration: number): { start: number; end: number } | null {
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  const s = clamp(start, 0, duration);
  const e = clamp(end, 0, duration);
  return s < e ? { start: s, end: e } : null;
}

// ---------------------------------------------------------------------------------------------
// Numeric helpers
// ---------------------------------------------------------------------------------------------

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}

function requireNumber(x: number, name: string): number {
  if (Number.isNaN(x)) throw new RangeError(`${name} must not be NaN`);
  return x;
}

/** A float strictly below `x` and within a few ulps of it. */
function justBelow(x: number): number {
  return x - Math.max(Math.abs(x) * Number.EPSILON, Number.MIN_VALUE);
}

/** Index of the last element `<= x` in the ascending array `values`, or -1 if there is none. */
function lastAtOrBelow(values: readonly number[], x: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
