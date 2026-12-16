import type { TimeMapper } from './timeMapper';
import { timelineSpan } from './zoomEdits';

const EPS = 1e-7;
export interface VideoClip {
  readonly start: number;
  readonly end: number;
  readonly visible: { readonly start: number; readonly end: number };
}

export function videoClips(splits: readonly number[], time: TimeMapper): VideoClip[] {
  const edges = [0, ...splits, time.duration];
  const result: VideoClip[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const start = edges[i]!, end = edges[i + 1]!;
    const visible = timelineSpan(time, start, end);
    if (visible) result.push({ start, end, visible });
  }
  return result;
}

/** A split adds a non-destructive edit boundary, without moving or deleting any output time. */
export function splitVideo(splits: readonly number[], time: TimeMapper, output: number, fps: number): number[] | undefined {
  if (!Number.isFinite(output) || !Number.isFinite(fps) || fps <= 0 || output <= 0 || output >= time.totalOutput()) return;
  const source = time.toSource(output);
  // When clicking an existing cut boundary the video is already visibly divided there.
  if (time.cutAt(output, EPS)) return;
  const clip = videoClips(splits, time).find((p) => source > p.start && source < p.end);
  if (!clip || output - clip.visible.start < 1 / fps - EPS || clip.visible.end - output < 1 / fps - EPS
    || splits.some((t) => Math.abs(t - source) <= EPS)) return;
  return [...splits, source].sort((a,b) => a - b);
}
