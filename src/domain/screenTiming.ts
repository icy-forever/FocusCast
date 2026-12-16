/**
 * The screen recorder appends one encoder run per resume. Encoded media may contain a tail
 * while the encoder shuts down, but the project clock stops immediately when pausing.
 * Keep those extra encoded frames out of the timeline without requiring a lossy re-encode.
 */
export interface ScreenRunTiming {
  readonly sourceTimeStart: number;
  readonly mediaStart: number;
  readonly mediaDuration: number;
}

export interface ScreenTiming {
  toMedia(sourceTime: number): number;
  fromMedia(mediaTime: number): { readonly sourceTime: number; readonly skipToSource?: number };
}

const EPS = 1e-7;
const identity: ScreenTiming = {
  toMedia: (t) => t,
  fromMedia: (t) => ({ sourceTime: t }),
};

export function createScreenTiming(runs: readonly ScreenRunTiming[] = []): ScreenTiming {
  if (!runs.length) return identity;
  const pieces = runs.map((r) => ({ ...r }));
  // A manifest with partial/unusable timing must not make previously playable files unusable.
  if (pieces.some((p, i) => !Number.isFinite(p.mediaStart) || p.mediaStart < 0 ||
      !Number.isFinite(p.sourceTimeStart) || p.sourceTimeStart < 0 ||
      !Number.isFinite(p.mediaDuration) || p.mediaDuration <= 0 ||
      (i !== 0 && (p.sourceTimeStart < pieces[i - 1]!.sourceTimeStart ||
                    p.mediaStart < pieces[i - 1]!.mediaStart + pieces[i - 1]!.mediaDuration - EPS)))) return identity;

  function indexAt(t: number, key: 'mediaStart' | 'sourceTimeStart'): number {
    let lo = 0;
    let hi = pieces.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pieces[mid]![key] <= t) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }
  return Object.freeze({
    toMedia(t: number) {
      const p = pieces[indexAt(t, 'sourceTimeStart')]!;
      return p.mediaStart + Math.max(0, Math.min(t - p.sourceTimeStart, Math.max(0, p.mediaDuration - EPS)));
    },
    fromMedia(t: number) {
      const i = indexAt(t, 'mediaStart');
      const p = pieces[i]!;
      const sourceTime = p.sourceTimeStart + Math.max(0, Math.min(t - p.mediaStart, p.mediaDuration));
      const after = pieces[i + 1];
      return after && (sourceTime >= after.sourceTimeStart || t >= p.mediaStart + p.mediaDuration)
        ? { sourceTime: after.sourceTimeStart, skipToSource: after.sourceTimeStart } : { sourceTime };
    },
  });
}
