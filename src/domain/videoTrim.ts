import type { TimeMapper } from './timeMapper';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export type TrimEdge = 'start' | 'end';

/**
 * Handles visible Output_Time inside the timeline and actual source seconds beyond its edges,
 * so the same pointer handle can both remove material and restore previously trimmed material.
 */
export function trimSourceAt(time: TimeMapper, edge: TrimEdge, proposedOutput: number): number | undefined {
  const first = time.pieces()[0], last = time.pieces().at(-1);
  if (!first || !last || !Number.isFinite(proposedOutput)) return;
  const total = time.totalOutput();
  const minKeep = Math.min(1 / 120, (last.sourceEnd - first.sourceStart) / 2);
  if (edge === 'start') {
    if (proposedOutput <= 0) return clamp(first.sourceStart + proposedOutput * first.speed, 0, last.sourceEnd - minKeep);
    return clamp(time.toSource(Math.min(total, proposedOutput)), 0, last.sourceEnd - minKeep);
  }
  if (proposedOutput >= total) return clamp(last.sourceEnd + (proposedOutput - total) * last.speed, first.sourceStart + minKeep, time.duration);
  return clamp(time.toSource(Math.max(0, proposedOutput)), first.sourceStart + minKeep, time.duration);
}
