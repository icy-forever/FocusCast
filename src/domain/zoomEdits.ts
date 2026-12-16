import { MIN_ZOOM_SEGMENT_SECONDS, type DeepReadonly, type ZoomSegment } from './model';
import type { SourceSpan } from './ranges';
import type { TimeMapper } from './timeMapper';
import { deepClone } from './util/clone';

type Track = readonly DeepReadonly<ZoomSegment>[];
const MIN = MIN_ZOOM_SEGMENT_SECONDS;
const EPS = 1e-9;
const clamp = (t: number, a: number, b: number) => Math.max(a, Math.min(t, b));

export function addManualZoom(track: Track, start: number, duration: number, id: string): ZoomSegment[] | null {
  if (!Number.isFinite(start) || start < 0 || start >= duration || track.some((s) => s.id === id)) return null;
  const i = track.findIndex((s) => s.end > start);
  const right = i < 0 ? undefined : track[i];
  if (right && right.start <= start) return null;
  const end = Math.min(start + 3, right?.start ?? duration);
  if (end - start < MIN - EPS) return null;
  const created: ZoomSegment = { id, start, end, scale: 2, focusMode: 'follow',
    enter: 0.6, exit: 0.6, easing: 'easeInOut', origin: 'manual' };
  const out = deepClone(track) as ZoomSegment[];
  out.splice(i < 0 ? out.length : i, 0, created);
  return out;
}

export type ZoomEditMode = 'move' | 'start' | 'end';

/** Moves/resizes the selected segment until the exact neighboring edge. */
export function changeZoomSpan(
  track: Track, id: string, mode: ZoomEditMode, target: number, duration: number,
): ZoomSegment[] {
  const result = deepClone(track) as ZoomSegment[];
  const index = result.findIndex((s) => s.id === id);
  const segment = result[index];
  if (!segment || !Number.isFinite(target)) return result;
  const lo = result[index - 1]?.end ?? 0;
  const hi = result[index + 1]?.start ?? duration;
  const length = segment.end - segment.start;
  const start = mode === 'move' ? clamp(target, lo, hi - length)
    : mode === 'start' ? clamp(target, lo, segment.end - MIN) : segment.start;
  const end = mode === 'move' ? Math.min(hi, start + length)
    : mode === 'end' ? clamp(target, segment.start + MIN, hi) : segment.end;
  if (Math.abs(start - segment.start) <= EPS && Math.abs(end - segment.end) <= EPS) return result;
  result[index] = { ...segment, start, end, origin: 'manual' };
  return result;
}

/** Map a source span through only the surviving pieces for Project Timeline geometry. */
export function timelineSpan(mapper: TimeMapper, start: number, end: number): SourceSpan | null {
  let left: number | undefined;
  let right = 0;
  for (const p of mapper.pieces()) {
    const a = Math.max(start, p.sourceStart);
    const b = Math.min(end, p.sourceEnd);
    if (b <= a) continue;
    left ??= p.outputStart + (a - p.sourceStart) / p.speed;
    right = p.outputStart + (b - p.sourceStart) / p.speed;
  }
  return left === undefined ? null : { start: left, end: right };
}

export function snapTimelineTime(time: number, times: readonly number[], pixelsPerSecond: number, ignore: boolean): number {
  if (ignore || !Number.isFinite(pixelsPerSecond) || pixelsPerSecond <= 0) return time;
  let target = time;
  let distance = 8 / pixelsPerSecond;
  for (const t of times) {
    const gap = Math.abs(time - t);
    if (gap <= distance) { target = t; distance = gap; }
  }
  return target;
}
