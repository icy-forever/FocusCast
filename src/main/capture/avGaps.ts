/**
 * Bookkeeping of device disconnects per track, in Source_Time seconds (Requirement 2.6).
 * `lost` opens an interval, `restored` closes it; `finish` closes open ones at the end of the
 * recording and merges overlapping or touching intervals.
 */
import type { AvGap, AvTrackKey } from '../../shared/avCapture';

export interface GapTracker {
  lost(key: AvTrackKey, atSec: number): void;
  restored(key: AvTrackKey, atSec: number): void;
  isLost(key: AvTrackKey): boolean;
  /** Closed, sorted, merged gaps per track, clamped to [0, durationSec]. */
  finish(durationSec: number): Map<AvTrackKey, AvGap[]>;
}

export function createGapTracker(): GapTracker {
  const closed = new Map<AvTrackKey, AvGap[]>();
  const open = new Map<AvTrackKey, number>();

  return {
    lost(key, atSec) {
      if (!open.has(key)) open.set(key, atSec);
    },
    restored(key, atSec) {
      const start = open.get(key);
      if (start === undefined) return;
      open.delete(key);
      const list = closed.get(key) ?? [];
      list.push({ start, end: Math.max(start, atSec) });
      closed.set(key, list);
    },
    isLost: (key) => open.has(key),
    finish(durationSec) {
      const result = new Map<AvTrackKey, AvGap[]>();
      const keys = new Set<AvTrackKey>([...closed.keys(), ...open.keys()]);
      for (const key of keys) {
        const raw = [...(closed.get(key) ?? [])];
        const openStart = open.get(key);
        if (openStart !== undefined) raw.push({ start: openStart, end: durationSec });
        result.set(key, mergeGaps(raw, durationSec));
      }
      return result;
    },
  };
}

export function mergeGaps(gaps: readonly AvGap[], durationSec: number): AvGap[] {
  const clamped = gaps
    .map((g) => ({ start: clamp(g.start, 0, durationSec), end: clamp(g.end, 0, durationSec) }))
    .filter((g) => g.end > g.start)
    .sort((a, b) => a.start - b.start);
  const out: AvGap[] = [];
  for (const g of clamped) {
    const last = out[out.length - 1];
    if (last && g.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, g.end) };
    } else {
      out.push(g);
    }
  }
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
