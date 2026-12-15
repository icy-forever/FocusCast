import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { MIN_KEPT_OUTPUT_SECONDS, createTimeMapper, type CutInput, type SpeedInput } from './timeMapper';

const cut = (id: string, start: number, end: number): CutInput => ({ id, start, end });
const speed = (start: number, end: number, value: number): SpeedInput => ({ start, end, speed: value });

describe('createTimeMapper', () => {
  it('is the identity without edits', () => {
    const m = createTimeMapper(10, [], []);
    expect(m.totalOutput()).toBe(10);
    expect(m.pieces()).toEqual([{ sourceStart: 0, sourceEnd: 10, outputStart: 0, outputEnd: 10, speed: 1 }]);
    expect(m.toOutput(3.25)).toBe(3.25);
    expect(m.toSource(7.5)).toBe(7.5);
    expect(m.toOutput(10)).toBe(10);
    expect(m.toSource(10)).toBe(10);
    expect(m.isCut(5)).toBe(false);
    expect(m.speedAt(5)).toBe(1);
    expect(m.cuts()).toEqual([]);
    expect(m.cutBoundariesOutput()).toEqual([]);
  });

  it('removes a single cut: its start is cut, its end is kept', () => {
    const m = createTimeMapper(10, [cut('a', 2, 5)], []);
    expect(m.totalOutput()).toBe(7);
    expect(m.pieces()).toEqual([
      { sourceStart: 0, sourceEnd: 2, outputStart: 0, outputEnd: 2, speed: 1 },
      { sourceStart: 5, sourceEnd: 10, outputStart: 2, outputEnd: 7, speed: 1 },
    ]);
    expect(m.toOutput(1)).toBe(1);
    expect(m.toOutput(2)).toBeNull();
    expect(m.toOutput(4.999)).toBeNull();
    expect(m.toOutput(5)).toBe(2);
    expect(m.toOutput(8)).toBe(5);
    expect(m.toOutput(10)).toBe(7);
    expect(m.isCut(1.999)).toBe(false);
    expect(m.isCut(2)).toBe(true);
    expect(m.isCut(5)).toBe(false);
    expect(m.toSource(1.5)).toBe(1.5);
    expect(m.toSource(6)).toBe(9);
    expect(m.cuts()).toEqual([{ outputTime: 2, sourceStart: 2, sourceEnd: 5, cutIds: ['a'] }]);
  });

  it('maps an output time on a cut boundary to the source time just after the cut', () => {
    const m = createTimeMapper(10, [cut('a', 2, 5)], []);
    expect(m.toSource(2)).toBe(5);

    // Kept time just before the cut stays before the cut's output position and round-trips.
    const before = 2 - 1e-9;
    const o = m.toOutput(before);
    expect(o).not.toBeNull();
    expect(o!).toBeLessThan(2);
    expect(Math.abs(m.toSource(o!) - before)).toBeLessThan(1e-12);
  });

  it('merges overlapping and touching cuts into one marker', () => {
    const m = createTimeMapper(10, [cut('b', 3, 6), cut('a', 2, 4), cut('c', 6, 7)], []);
    expect(m.totalOutput()).toBe(5);
    expect(m.cuts()).toEqual([{ outputTime: 2, sourceStart: 2, sourceEnd: 7, cutIds: ['a', 'b', 'c'] }]);
    expect(m.toOutput(6.5)).toBeNull();
    expect(m.toOutput(7)).toBe(2);
  });

  it('trims the start and end with cuts touching the bounds, clamping to the duration', () => {
    const m = createTimeMapper(10, [cut('start', 0, 1), cut('end', 9, 12)], []);
    expect(m.totalOutput()).toBe(8);
    expect(m.pieces()).toEqual([{ sourceStart: 1, sourceEnd: 9, outputStart: 0, outputEnd: 8, speed: 1 }]);
    expect(m.toOutput(0)).toBeNull();
    expect(m.toOutput(1)).toBe(0);
    expect(m.toOutput(9.99)).toBeNull();
    expect(m.toOutput(10)).toBe(8);
    expect(m.toSource(0)).toBe(1);
    expect(m.toSource(8)).toBe(10);
    expect(m.cutBoundariesOutput()).toEqual([0, 8]);
    expect(m.cuts()[1]).toMatchObject({ sourceStart: 9, sourceEnd: 10 });
  });

  it('halves the output length of a 2x speed range', () => {
    const m = createTimeMapper(10, [], [speed(2, 6, 2)]);
    expect(m.totalOutput()).toBe(8);
    expect(m.toOutput(4)).toBe(3);
    expect(m.toOutput(6)).toBe(4);
    expect(m.toSource(3)).toBe(4);
    expect(m.speedAt(1)).toBe(1);
    expect(m.speedAt(2)).toBe(2);
    expect(m.speedAt(5.9)).toBe(2);
    expect(m.speedAt(6)).toBe(1);
  });

  it('lets a cut win over an overlapping speed range', () => {
    const m = createTimeMapper(10, [cut('a', 4, 6)], [speed(2, 8, 2)]);
    expect(m.pieces()).toEqual([
      { sourceStart: 0, sourceEnd: 2, outputStart: 0, outputEnd: 2, speed: 1 },
      { sourceStart: 2, sourceEnd: 4, outputStart: 2, outputEnd: 3, speed: 2 },
      { sourceStart: 6, sourceEnd: 8, outputStart: 3, outputEnd: 4, speed: 2 },
      { sourceStart: 8, sourceEnd: 10, outputStart: 4, outputEnd: 6, speed: 1 },
    ]);
    expect(m.totalOutput()).toBe(6);
    expect(m.toOutput(5)).toBeNull();
    expect(m.toOutput(7)).toBe(3.5);
    expect(m.toSource(3)).toBe(6);
  });

  it('accepts speed ranges in any order and never mutates its inputs', () => {
    const cuts = [cut('a', 8.5, 9)];
    const unsorted = [speed(6, 8, 4), speed(1, 3, 0.5)];
    const snapshot = structuredClone({ cuts, unsorted });

    const m = createTimeMapper(10, cuts, unsorted);
    const sorted = createTimeMapper(10, cuts, [...unsorted].reverse());
    expect(m.pieces()).toEqual(sorted.pieces());
    // 1 + 2/0.5 + 3 + 2/4 + 0.5 (8..8.5) + 1 (9..10)
    expect(m.totalOutput()).toBe(10);
    expect({ cuts, unsorted }).toEqual(snapshot);
    expect(Object.isFrozen(m.pieces())).toBe(true);
    expect(Object.isFrozen(m.pieces()[0])).toBe(true);
  });

  it('merges adjacent pieces with the same speed', () => {
    const m = createTimeMapper(10, [], [speed(0, 5, 1), speed(5, 7, 2), speed(7, 8, 2)]);
    expect(m.pieces().map((p) => [p.sourceStart, p.sourceEnd, p.speed])).toEqual([
      [0, 5, 1],
      [5, 8, 2],
      [8, 10, 1],
    ]);
  });

  it('clamps out-of-range times', () => {
    const m = createTimeMapper(10, [cut('a', 2, 5)], []);
    expect(m.toSource(-1)).toBe(0);
    expect(m.toSource(-Infinity)).toBe(0);
    expect(m.toSource(100)).toBe(10);
    expect(m.toSource(Infinity)).toBe(10);
    expect(m.toOutput(-3)).toBe(0);
    expect(m.toOutput(42)).toBe(7);
    expect(m.isCut(-1)).toBe(false);

    const trimmed = createTimeMapper(10, [cut('a', 0, 1)], []);
    expect(trimmed.toOutput(-1)).toBeNull();
    expect(trimmed.isCut(-1)).toBe(true);
  });

  it('handles a fully cut timeline', () => {
    const m = createTimeMapper(5, [cut('all', 0, 5)], []);
    expect(m.pieces()).toEqual([]);
    expect(m.totalOutput()).toBe(0);
    expect(m.toOutput(0)).toBeNull();
    expect(m.toOutput(4.9)).toBeNull();
    expect(m.toOutput(5)).toBe(0);
    expect(m.toSource(0)).toBe(5);
    expect(m.toSource(3)).toBe(5);
    expect(m.cuts()).toEqual([{ outputTime: 0, sourceStart: 0, sourceEnd: 5, cutIds: ['all'] }]);
  });

  it('finds cut markers by output time within a tolerance', () => {
    const m = createTimeMapper(10, [cut('a', 2, 5), cut('b', 7, 8)], []);
    expect(m.cutBoundariesOutput()).toEqual([2, 4]);
    expect(m.cutAt(2)?.cutIds).toEqual(['a']);
    expect(m.cutAt(2.05)).toBeNull();
    expect(m.cutAt(2.05, 0.1)?.cutIds).toEqual(['a']);
    expect(m.cutAt(3.9, 0.2)?.cutIds).toEqual(['b']);
    expect(m.cutAt(3, 1)?.cutIds).toEqual(['a']); // equidistant: the earlier marker wins
  });

  it('absorbs kept slivers shorter than MIN_KEPT_OUTPUT_SECONDS into the surrounding cut', () => {
    const tiny = MIN_KEPT_OUTPUT_SECONDS / 10;
    const m = createTimeMapper(10, [cut('a', 2, 5), cut('b', 5 + tiny, 6)], []);
    expect(m.cuts()).toEqual([{ outputTime: 2, sourceStart: 2, sourceEnd: 6, cutIds: ['a', 'b'] }]);
    expect(m.isCut(5)).toBe(true);

    const atStart = createTimeMapper(10, [cut('a', tiny, 3)], []);
    expect(atStart.cuts()).toEqual([{ outputTime: 0, sourceStart: 0, sourceEnd: 3, cutIds: ['a'] }]);
    expect(atStart.isCut(0)).toBe(true);
  });

  it('ignores invalid ranges and rejects NaN times and invalid durations', () => {
    const m = createTimeMapper(
      10,
      [cut('nan', Number.NaN, 3), cut('reversed', 5, 2), { start: 8, end: 9 }],
      [speed(0, 2, 0), speed(2, 4, Number.NaN), speed(4, 6, -1)],
    );
    expect(m.totalOutput()).toBe(9);
    expect(m.cuts()).toEqual([{ outputTime: 8, sourceStart: 8, sourceEnd: 9, cutIds: [] }]);

    expect(() => createTimeMapper(Number.NaN, [], [])).toThrow(RangeError);
    expect(() => createTimeMapper(-1, [], [])).toThrow(RangeError);
    expect(() => createTimeMapper(Infinity, [], [])).toThrow(RangeError);
    expect(() => m.toOutput(Number.NaN)).toThrow(RangeError);
    expect(() => m.toSource(Number.NaN)).toThrow(RangeError);
    expect(() => m.isCut(Number.NaN)).toThrow(RangeError);
  });

  it('round-trips exactly enough for a 3-hour project with hundreds of ranges', () => {
    const duration = 3 * 3600;
    const cuts: CutInput[] = [];
    const speeds: SpeedInput[] = [];
    for (let i = 0; i < 300; i++) {
      const base = i * 36;
      cuts.push(cut(`c${i}`, base + 10, base + 10 + 1.37));
      speeds.push(speed(base + 20, base + 20 + 7.3, [0.25, 0.5, 1.5, 2, 4, 8][i % 6]!));
    }
    const m = createTimeMapper(duration, cuts, speeds);
    let worst = 0;
    for (let t = 0; t <= duration; t += 0.0137) {
      const o = m.toOutput(t);
      if (o === null) continue;
      worst = Math.max(worst, Math.abs(m.toSource(o) - t));
    }
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('createTimeMapper sanity property', () => {
  const fraction = fc.double({ min: 0, max: 1, noNaN: true });
  const speedValue = fc.double({ min: 0.25, max: 8, noNaN: true });

  const arbCase = fc
    .record({
      duration: fc.double({ min: 0.01, max: 10_800, noNaN: true }),
      cutPairs: fc.array(fc.tuple(fraction, fraction), { maxLength: 30 }),
      speedPoints: fc.uniqueArray(fraction, { maxLength: 60 }),
      speedValues: fc.array(speedValue, { minLength: 30, maxLength: 30 }),
      samples: fc.array(fc.tuple(fraction, fraction), { minLength: 1, maxLength: 20 }),
    })
    .map(({ duration, cutPairs, speedPoints, speedValues, samples }) => {
      const cuts = cutPairs.map(([a, b], i) => cut(`c${i}`, Math.min(a, b) * duration, Math.max(a, b) * duration));
      // Non-overlapping speed ranges from consecutive sorted points, passed in reverse order.
      const points = [...speedPoints].sort((a, b) => a - b);
      const speeds: SpeedInput[] = [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        speeds.push(speed(points[i]! * duration, points[i + 1]! * duration, speedValues[i / 2] ?? 1));
      }
      return { duration, cuts, speeds: speeds.reverse(), samples };
    });

  it('pieces tile the output, sum to the total, and kept times round-trip', () => {
    assertProperty(
      fc.property(arbCase, ({ duration, cuts, speeds, samples }) => {
        const m = createTimeMapper(duration, cuts, speeds);
        const pieces = m.pieces();
        const total = m.totalOutput();

        // Pieces are ordered, contiguous in output, and lie in kept time.
        let expectedOutputStart = 0;
        let prevSourceEnd = 0;
        let lengthSum = 0;
        for (const p of pieces) {
          expect(p.outputStart).toBe(expectedOutputStart);
          expect(p.outputEnd).toBeGreaterThanOrEqual(p.outputStart);
          expect(p.sourceEnd).toBeGreaterThan(p.sourceStart);
          expect(p.sourceStart).toBeGreaterThanOrEqual(prevSourceEnd);
          expect(m.isCut(p.sourceStart)).toBe(false);
          expectedOutputStart = p.outputEnd;
          prevSourceEnd = p.sourceEnd;
          lengthSum += (p.sourceEnd - p.sourceStart) / p.speed;
        }
        expect(expectedOutputStart).toBe(total);
        expect(Math.abs(lengthSum - total)).toBeLessThanOrEqual(1e-9 * Math.max(1, total));

        for (const [u, v] of samples) {
          // Kept times from anywhere on the source timeline and from inside a random piece.
          const piece = pieces[Math.min(pieces.length - 1, Math.floor(u * pieces.length))];
          const candidates = [u * duration];
          if (piece) candidates.push(piece.sourceStart + v * (piece.sourceEnd - piece.sourceStart));
          for (const t of candidates) {
            const o = m.toOutput(t);
            expect(o === null).toBe(m.isCut(t));
            if (o !== null) expect(Math.abs(m.toSource(o) - t)).toBeLessThan(1e-6);
          }

          // toSource never lands inside a cut.
          const s = m.toSource(u * total);
          expect(m.isCut(s)).toBe(false);
          expect(m.toOutput(s)).not.toBeNull();
        }
      }),
    );
  });
});
