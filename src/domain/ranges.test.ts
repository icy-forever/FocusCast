import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { createDefaultProject, parseProject, type CutRange, type SpeedRange } from './model';
import {
  MAX_SPEED,
  MIN_SPEED,
  SPEED_PRESETS,
  TRIM_END_ID,
  TRIM_START_ID,
  addCut,
  addCutFromOutputSelection,
  insertSpeedFromOutputSelection,
  insertSpeedRange,
  outputSelectionToSource,
  removeSpeedRange,
  restoreCut,
  restoreCutAtOutput,
  setTrimEnd,
  setTrimStart,
  type IdFactory,
  type TimelineEdits,
} from './ranges';
import { createTimeMapper } from './timeMapper';
import { deepClone, deepFreeze } from './util/clone';

/** Deterministic id factory: n1, n2, ... */
function idGen(prefix = 'n'): IdFactory {
  let n = 0;
  return () => `${prefix}${++n}`;
}

/** Id factory for calls that must not create anything. */
const noId: IdFactory = () => {
  throw new Error('newId must not be called');
};

const cut = (id: string, start: number, end: number): CutRange => ({ id, start, end });
const sp = (id: string, start: number, end: number, speed: number): SpeedRange => ({ id, start, end, speed });

function timeline(duration: number, cutRanges: CutRange[], speedRanges: SpeedRange[] = []) {
  return deepFreeze({ duration, cutRanges, speedRanges });
}

function totalOutput(t: TimelineEdits): number {
  return createTimeMapper(t.duration, t.cutRanges, t.speedRanges).totalOutput();
}

/** Whether the ranges pass the project schema when embedded in a project. */
function validInProject(duration: number, cutRanges: CutRange[], speedRanges: SpeedRange[]): boolean {
  const project = createDefaultProject({
    media: { screen: 'screen.mp4' },
    sourceFrame: { width: 1920, height: 1080 },
    duration,
    inputLogRef: 'events.jsonl',
  });
  return parseProject({ ...project, cutRanges, speedRanges }).ok;
}

describe('addCut', () => {
  it('appends a new cut with an injected id', () => {
    const cuts = deepFreeze([cut('a', 6, 8)]);
    const result = addCut(cuts, { start: 2, end: 5 }, 10, idGen());
    expect(result).toEqual([cut('a', 6, 8), cut('n1', 2, 5)]);
    expect(result).not.toBe(cuts);
    expect(result[0]).not.toBe(cuts[0]);
  });

  it('clamps to [0, duration]', () => {
    expect(addCut([], { start: -3, end: 12 }, 10, idGen())).toEqual([cut('n1', 0, 10)]);
  });

  it('ignores empty, reversed and out-of-range selections without using an id', () => {
    const cuts = deepFreeze([cut('a', 1, 2)]);
    for (const range of [
      { start: 4, end: 4 },
      { start: 5, end: 2 },
      { start: 11, end: 15 },
      { start: -5, end: -1 },
    ]) {
      const result = addCut(cuts, range, 10, noId);
      expect(result).toEqual([cut('a', 1, 2)]);
      expect(result).not.toBe(cuts);
    }
  });

  it('stores a cut over an existing cut separately; the marker lists both ids', () => {
    const result = addCut(deepFreeze([cut('a', 2, 5)]), { start: 3, end: 7 }, 10, idGen());
    expect(result).toEqual([cut('a', 2, 5), cut('n1', 3, 7)]);
    expect(createTimeMapper(10, result, []).cuts()).toEqual([
      { outputTime: 2, sourceStart: 2, sourceEnd: 7, cutIds: ['a', 'n1'] },
    ]);
    expect(validInProject(10, result, [])).toBe(true);
  });

  it('rejects NaN bounds, invalid durations and unusable ids', () => {
    expect(() => addCut([], { start: Number.NaN, end: 2 }, 10, idGen())).toThrow(RangeError);
    expect(() => addCut([], { start: 1, end: 2 }, Number.NaN, idGen())).toThrow(RangeError);
    expect(() => addCut([], { start: 1, end: 2 }, -1, idGen())).toThrow(RangeError);
    expect(() => addCut([cut('a', 5, 6)], { start: 1, end: 2 }, 10, () => 'a')).toThrow(/already used/);
    expect(() => addCut([], { start: 1, end: 2 }, 10, () => '')).toThrow();
    expect(() => addCut([], { start: 1, end: 2 }, 10, () => TRIM_START_ID)).toThrow(/reserved/);
  });
});

describe('addCutFromOutputSelection', () => {
  // Output timeline of `withCut`: source [0, 2) -> output [0, 2), cut [2, 5), source [5, 10] -> output [2, 7].
  const withCut = timeline(10, [cut('a', 2, 5)]);

  it('converts an output selection across an existing cut, in either order', () => {
    const result = addCutFromOutputSelection(withCut, 3, 1, idGen());
    expect(result).toEqual([cut('a', 2, 5), cut('n1', 1, 6)]);
    const after = { ...withCut, cutRanges: result };
    expect(totalOutput(after)).toBe(5);
    expect(createTimeMapper(10, result, []).cuts()[0]?.cutIds).toEqual(['n1', 'a']);
  });

  it('accounts for speed ranges when converting', () => {
    // Source [6, 10) at 2x plays at output [3, 5).
    const t = timeline(10, [cut('a', 2, 5)], [sp('s', 6, 10, 2)]);
    const result = addCutFromOutputSelection(t, 3.5, 4.5, idGen());
    expect(result).toEqual([cut('a', 2, 5), cut('n1', 7, 9)]);
    expect(totalOutput({ ...t, cutRanges: result })).toBe(4);
  });

  it('stops before a cut when the selection ends on its marker and starts after it when it starts there', () => {
    expect(addCutFromOutputSelection(withCut, 1, 2, idGen())).toEqual([cut('a', 2, 5), cut('n1', 1, 2)]);
    expect(addCutFromOutputSelection(withCut, 2, 3, idGen())).toEqual([cut('a', 2, 5), cut('n1', 5, 6)]);
  });

  it('ignores empty and out-of-range selections', () => {
    expect(addCutFromOutputSelection(withCut, 4, 4, noId)).toEqual([cut('a', 2, 5)]);
    expect(addCutFromOutputSelection(withCut, 8, 9, noId)).toEqual([cut('a', 2, 5)]);
    expect(outputSelectionToSource(withCut, -2, -1)).toBeNull();
    expect(() => outputSelectionToSource(withCut, Number.NaN, 1)).toThrow(RangeError);
  });
});

describe('setTrimStart / setTrimEnd', () => {
  const base = deepFreeze([cut('a', 2, 5)]);

  it('sets, updates and clears the start trim', () => {
    const set = deepFreeze(setTrimStart(base, 1, 10));
    expect(set).toEqual([cut('a', 2, 5), cut(TRIM_START_ID, 0, 1)]);

    const updated = setTrimStart(set, 1.5, 10);
    expect(updated).toEqual([cut('a', 2, 5), cut(TRIM_START_ID, 0, 1.5)]);

    expect(setTrimStart(set, 0, 10)).toEqual([cut('a', 2, 5)]);
    expect(setTrimStart(set, -1, 10)).toEqual([cut('a', 2, 5)]);
    expect(setTrimStart(base, 20, 10)).toEqual([cut('a', 2, 5), cut(TRIM_START_ID, 0, 10)]);
  });

  it('sets, updates and clears the end trim', () => {
    const set = deepFreeze(setTrimEnd(base, 8, 10));
    expect(set).toEqual([cut('a', 2, 5), cut(TRIM_END_ID, 8, 10)]);

    expect(setTrimEnd(set, 7, 10)).toEqual([cut('a', 2, 5), cut(TRIM_END_ID, 7, 10)]);
    expect(setTrimEnd(set, 10, 10)).toEqual([cut('a', 2, 5)]);
    expect(setTrimEnd(set, 12, 10)).toEqual([cut('a', 2, 5)]);
  });

  it('keeps one trim of each kind and trims the output', () => {
    const cuts = setTrimEnd(setTrimStart(setTrimStart(base, 3, 10), 1, 10), 8, 10);
    expect(cuts.filter((c) => c.id === TRIM_START_ID)).toHaveLength(1);
    expect(cuts).toEqual([cut('a', 2, 5), cut(TRIM_START_ID, 0, 1), cut(TRIM_END_ID, 8, 10)]);
    // Kept: source [1, 2) and [5, 8).
    expect(createTimeMapper(10, cuts, []).totalOutput()).toBe(4);
    expect(validInProject(10, cuts, [])).toBe(true);
  });
});

describe('restoreCut / restoreCutAtOutput', () => {
  // Merged markers: [2, 7) from a, b, c at output 2, and [8, 9) from d at output 3.
  const t = timeline(10, [cut('a', 2, 4), cut('b', 3, 6), cut('c', 6, 7), cut('d', 8, 9)]);

  it('restores every cut merged into a marker', () => {
    const marker = createTimeMapper(t.duration, t.cutRanges, []).cuts()[0]!;
    expect(marker.cutIds).toEqual(['a', 'b', 'c']);
    expect(restoreCut(t.cutRanges, marker)).toEqual([cut('d', 8, 9)]);
  });

  it('finds the marker at an output time within the tolerance', () => {
    expect(restoreCutAtOutput(t, 2.05, 0.1)).toEqual([cut('d', 8, 9)]);
    expect(restoreCutAtOutput(t, 3)).toEqual([cut('a', 2, 4), cut('b', 3, 6), cut('c', 6, 7)]);
  });

  it('returns the cuts unchanged when no marker is close enough', () => {
    const result = restoreCutAtOutput(t, 2.5, 0.1);
    expect(result).toEqual(t.cutRanges);
    expect(result).not.toBe(t.cutRanges);
  });
});

describe('insertSpeedRange', () => {
  it('inserts into an empty list', () => {
    expect(insertSpeedRange([], { start: 1, end: 3, speed: 2 }, 10, idGen())).toEqual([sp('n1', 1, 3, 2)]);
  });

  it('splits a range in the middle: the left part keeps the id, the right part gets a new one', () => {
    const result = insertSpeedRange(deepFreeze([sp('s', 0, 10, 2)]), { start: 4, end: 6, speed: 4 }, 10, idGen());
    expect(result).toEqual([sp('s', 0, 4, 2), sp('n1', 4, 6, 4), sp('n2', 6, 10, 2)]);
    expect(validInProject(10, [], result)).toBe(true);
  });

  it('trims ranges overlapping on both sides and removes covered ones', () => {
    const speeds = deepFreeze([sp('a', 0, 4, 2), sp('b', 4, 6, 0.5), sp('c', 6, 10, 4)]);
    expect(insertSpeedRange(speeds, { start: 3, end: 7, speed: 8 }, 10, idGen())).toEqual([
      sp('a', 0, 3, 2),
      sp('n1', 3, 7, 8),
      sp('c', 7, 10, 4),
    ]);
  });

  it('leaves touching ranges alone', () => {
    const speeds = deepFreeze([sp('a', 0, 3, 2), sp('b', 5, 6, 4)]);
    expect(insertSpeedRange(speeds, { start: 3, end: 5, speed: 0.5 }, 10, idGen())).toEqual([
      sp('a', 0, 3, 2),
      sp('n1', 3, 5, 0.5),
      sp('b', 5, 6, 4),
    ]);
  });

  it('clears the region for speed 1 without storing a 1x range', () => {
    expect(insertSpeedRange(deepFreeze([sp('s', 0, 10, 2)]), { start: 4, end: 6, speed: 1 }, 10, idGen())).toEqual([
      sp('s', 0, 4, 2),
      sp('n1', 6, 10, 2),
    ]);
    expect(insertSpeedRange(deepFreeze([sp('a', 2, 4, 2)]), { start: 0, end: 10, speed: 1 }, 10, noId)).toEqual([]);
  });

  it('returns ranges sorted by start even from unsorted input', () => {
    const speeds = deepFreeze([sp('c', 6, 10, 4), sp('a', 0, 2, 2)]);
    expect(insertSpeedRange(speeds, { start: 3, end: 4, speed: 0.5 }, 10, idGen())).toEqual([
      sp('a', 0, 2, 2),
      sp('n1', 3, 4, 0.5),
      sp('c', 6, 10, 4),
    ]);
    expect(insertSpeedRange(speeds, { start: 5, end: 5, speed: 2 }, 10, noId)).toEqual([
      sp('a', 0, 2, 2),
      sp('c', 6, 10, 4),
    ]);
  });

  it('clamps to [0, duration]', () => {
    expect(insertSpeedRange([], { start: -1, end: 20, speed: 2 }, 10, idGen())).toEqual([sp('n1', 0, 10, 2)]);
  });

  it('accepts the limits and every preset, and rejects other speeds', () => {
    expect(SPEED_PRESETS).toEqual([0.5, 1.5, 2, 4, 8]);
    for (const speed of [MIN_SPEED, MAX_SPEED, ...SPEED_PRESETS]) {
      expect(insertSpeedRange([], { start: 0, end: 1, speed }, 10, idGen())).toEqual([sp('n1', 0, 1, speed)]);
    }
    for (const speed of [0, 0.2, 8.5, -2, Number.NaN, Infinity]) {
      expect(() => insertSpeedRange([], { start: 0, end: 1, speed }, 10, noId)).toThrow(RangeError);
    }
  });
});

describe('insertSpeedFromOutputSelection / removeSpeedRange', () => {
  it('converts an output selection across an existing cut; the range covers the cut', () => {
    const t = timeline(10, [cut('a', 2, 5)]);
    const result = insertSpeedFromOutputSelection(t, 1, 3, 2, idGen());
    expect(result).toEqual([sp('n1', 1, 6, 2)]);
    // Kept: [0, 1) at 1x, [1, 2) and [5, 6) at 2x, [6, 10) at 1x.
    expect(totalOutput({ ...t, speedRanges: result })).toBe(6);
    expect(validInProject(10, [...t.cutRanges], result)).toBe(true);
  });

  it('resets an output selection to normal speed with speed 1', () => {
    // Output [1, 2] at 2x is source [2, 4).
    const t = timeline(10, [], [sp('s', 0, 10, 2)]);
    const result = insertSpeedFromOutputSelection(t, 2, 1, 1, idGen());
    expect(result).toEqual([sp('s', 0, 2, 2), sp('n1', 4, 10, 2)]);
    expect(totalOutput({ ...t, speedRanges: result })).toBe(6);
  });

  it('validates the speed even for an empty selection', () => {
    const t = timeline(10, []);
    expect(() => insertSpeedFromOutputSelection(t, 1, 1, 9, noId)).toThrow(RangeError);
    expect(insertSpeedFromOutputSelection(t, 1, 1, 2, noId)).toEqual([]);
  });

  it('removes a range by id', () => {
    const speeds = deepFreeze([sp('a', 0, 1, 2), sp('b', 2, 3, 4), sp('c', 4, 5, 0.5)]);
    expect(removeSpeedRange(speeds, 'b')).toEqual([sp('a', 0, 1, 2), sp('c', 4, 5, 0.5)]);
    expect(removeSpeedRange(speeds, 'zzz')).toEqual(speeds);
  });
});

describe('non-mutation', () => {
  it('leaves every input unchanged', () => {
    const cuts = [cut('a', 2, 5), cut(TRIM_START_ID, 0, 1)];
    const speeds = [sp('s', 0, 10, 2)];
    const t = { duration: 10, cutRanges: cuts, speedRanges: speeds };
    const before = deepClone(t);
    deepFreeze(t);

    addCut(cuts, { start: 6, end: 7 }, 10, idGen());
    addCutFromOutputSelection(t, 1, 2, idGen());
    setTrimStart(cuts, 0.5, 10);
    setTrimEnd(cuts, 9, 10);
    restoreCut(cuts, { cutIds: ['a'] });
    restoreCutAtOutput(t, 1, 0.1);
    insertSpeedRange(speeds, { start: 3, end: 4, speed: 4 }, 10, idGen());
    insertSpeedFromOutputSelection(t, 2, 3, 1, idGen());
    removeSpeedRange(speeds, 's');

    expect(t).toEqual(before);
  });
});

describe('insertSpeedRange properties', () => {
  const SPEEDS = [MIN_SPEED, 0.5, 1, 1.5, 2, 4, MAX_SPEED] as const;
  const GRID = 20;

  /** Ranges on a coarse grid (so bounds often coincide), some reaching outside [0, duration]. */
  const insertion = fc.record({
    a: fc.integer({ min: -2, max: GRID + 2 }),
    b: fc.integer({ min: -2, max: GRID + 2 }),
    speed: fc.constantFrom(...SPEEDS),
  });

  it('keeps ranges sorted and disjoint, and the last insertion covering a time sets its speed', () => {
    assertProperty(
      fc.property(fc.double({ min: 1, max: 600, noNaN: true }), fc.array(insertion, { maxLength: 25 }), (duration, ops) => {
        const at = (k: number): number => (k / GRID) * duration;
        const inserted = ops.map((op) => ({
          start: at(Math.min(op.a, op.b)),
          end: at(Math.max(op.a, op.b)),
          speed: op.speed,
        }));

        const newId = idGen();
        let speeds: SpeedRange[] = [];
        for (const range of inserted) speeds = insertSpeedRange(deepFreeze(speeds), range, duration, newId);

        speeds.forEach((r, i) => {
          expect(r.start).toBeGreaterThanOrEqual(0);
          expect(r.end).toBeLessThanOrEqual(duration);
          expect(r.end).toBeGreaterThan(r.start);
          expect(r.speed).not.toBe(1);
          const previous = speeds[i - 1];
          if (previous !== undefined) expect(previous.end).toBeLessThanOrEqual(r.start);
        });
        expect(new Set(speeds.map((r) => r.id)).size).toBe(speeds.length);
        expect(validInProject(duration, [], speeds)).toBe(true);

        // Samples on every grid point and halfway between them.
        for (let j = 0; j < 2 * GRID; j++) {
          const t = (j / (2 * GRID)) * duration;
          const expected =
            inserted.findLast((r) => Math.max(r.start, 0) <= t && t < Math.min(r.end, duration))?.speed ?? 1;
          const actual = speeds.find((r) => r.start <= t && t < r.end)?.speed ?? 1;
          expect(actual).toBe(expected);
        }
      }),
    );
  });
});
