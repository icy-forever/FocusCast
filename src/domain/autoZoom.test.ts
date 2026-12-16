import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import {
  MULTI_CLICK_MAX_COUNT,
  MULTI_CLICK_WINDOW_SECONDS,
  clicksFromEvents,
  generateAutoZoom,
  type Click,
} from './autoZoom';
import type { InputEvent } from './input/events';
import {
  DEFAULT_STYLE,
  MIN_ZOOM_SEGMENT_SECONDS,
  createDefaultProject,
  parseProject,
  type AutoZoomParams,
  type ZoomSegment,
} from './model';
import { deepClone, deepFreeze } from './util/clone';

function params(overrides: Partial<AutoZoomParams> = {}): AutoZoomParams {
  return { ...DEFAULT_STYLE.autoZoom, ...overrides };
}

function click(t: number, x = 0.5, y = 0.5, outside = false): Click {
  return { t, x, y, outside };
}

/** [start, end] pairs rounded to the microsecond, for readable float comparisons. */
function spans(segments: readonly ZoomSegment[]): [number, number][] {
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  return segments.map((s) => [round(s.start), round(s.end)]);
}

function projectWith(duration: number, zoomSegments: ZoomSegment[]) {
  const project = createDefaultProject({
    media: { screen: 'media/screen.mp4' },
    sourceFrame: { width: 1920, height: 1080 },
    duration,
    inputLogRef: 'events.jsonl',
  });
  project.zoomSegments = zoomSegments;
  return project;
}

describe('clicksFromEvents', () => {
  it('keeps only left-button presses, in log order', () => {
    const noMods = { ctrl: false, alt: false, shift: false, meta: false };
    const events: InputEvent[] = [
      { t: 0.1, type: 'move', x: 0.1, y: 0.1, outside: false },
      { t: 0.2, type: 'down', button: 'left', x: 0.2, y: 0.3, outside: false },
      { t: 0.3, type: 'up', button: 'left', x: 0.2, y: 0.3, outside: false },
      { t: 0.4, type: 'down', button: 'right', x: 0.5, y: 0.5, outside: false },
      { t: 0.5, type: 'down', button: 'middle', x: 0.5, y: 0.5, outside: false },
      { t: 0.6, type: 'wheel', dx: 0, dy: -1, x: 0.5, y: 0.5, outside: false },
      { t: 0.7, type: 'key', action: 'down', code: 'KeyA', mods: noMods },
      { t: 0.8, type: 'cursorShape', shape: 'hand' },
      { t: 0.9, type: 'down', button: 'left', x: 1.2, y: 0.5, outside: true },
    ];
    expect(clicksFromEvents(events)).toEqual([
      { t: 0.2, x: 0.2, y: 0.3, outside: false },
      { t: 0.9, x: 1.2, y: 0.5, outside: true },
    ]);
  });
});

describe('generateAutoZoom', () => {
  it('returns no segments when auto zoom is disabled (6.9)', () => {
    expect(generateAutoZoom([click(10)], params({ enabled: false }), 60)).toEqual([]);
  });

  it('returns no segments without usable clicks', () => {
    expect(generateAutoZoom([], params(), 60)).toEqual([]);
  });

  it('creates an auto, follow-mode segment around a single click with the default timing (6.1, 6.3, 6.4)', () => {
    const segments = generateAutoZoom([click(10)], params(), 60);
    expect(segments).toEqual([
      {
        id: 'auto_9500',
        start: 9.5,
        end: 12,
        scale: 2,
        focusMode: 'follow',
        enter: 0.6,
        exit: 0.6,
        easing: 'easeInOut',
        origin: 'auto',
      },
    ]);
    expect(segments[0]).not.toHaveProperty('focus');
  });

  it('uses the configured lead, hold, zoom, transitions and easing', () => {
    const custom = params({ preRoll: 1, postRoll: 3, defaultScale: 3, enter: 0.3, exit: 1.2, easing: 'spring' });
    const [segment] = generateAutoZoom([click(10)], custom, 60);
    expect(segment).toMatchObject({ start: 9, end: 13, scale: 3, enter: 0.3, exit: 1.2, easing: 'spring' });
  });

  it('groups clicks whose gap is at most mergeGap (6.2)', () => {
    expect(spans(generateAutoZoom([click(10), click(12.4, 0.8)], params(), 60))).toEqual([[9.5, 14.4]]);
    expect(spans(generateAutoZoom([click(10), click(12.5, 0.8)], params(), 60))).toEqual([[9.5, 14.5]]);
  });

  it('groups decimal timestamps exactly at the configured gap', () => {
    const settings = params({ mergeGap: 2.5, preRoll: .1, postRoll: .64 });
    expect(generateAutoZoom([click(1.9), click(4.4)], settings, 8)).toHaveLength(1);
    expect(generateAutoZoom([click(1.9), click(4.40001)], settings, 8)).toHaveLength(2);
  });

  it('splits clicks further apart than mergeGap (6.2)', () => {
    // With the defaults preRoll + postRoll equals mergeGap, so split groups never overlap.
    expect(spans(generateAutoZoom([click(10), click(12.6, 0.8)], params(), 60))).toEqual([
      [9.5, 12],
      [12.1, 14.6],
    ]);
  });

  it('merges separate groups whose extended segments overlap (6.5)', () => {
    const p = params({ mergeGap: 1, preRoll: 0.5, postRoll: 2 });
    // Groups [10] and [11.5] become [9.5, 12] and [11, 13.5], which overlap.
    expect(spans(generateAutoZoom([click(10), click(11.5, 0.8)], p, 60))).toEqual([[9.5, 13.5]]);
  });

  it('keeps touching segments separate (6.5)', () => {
    const p = params({ mergeGap: 1, preRoll: 0.5, postRoll: 1.5 });
    expect(spans(generateAutoZoom([click(10), click(12, 0.8)], p, 60))).toEqual([
      [9.5, 11.5],
      [11.5, 13.5],
    ]);
  });

  it('sorts clicks given out of order', () => {
    expect(spans(generateAutoZoom([click(12.6, 0.8), click(10)], params(), 60))).toEqual([
      [9.5, 12],
      [12.1, 14.6],
    ]);
  });

  it('treats a double click as one click at the time of the first (6.6)', () => {
    expect(spans(generateAutoZoom([click(10), click(10.2)], params(), 60))).toEqual([[9.5, 12]]);
  });

  it('treats a triple click as one click when each click follows the previous one quickly (6.6)', () => {
    // The third click is 0.8 s after the first but only 0.4 s after the second.
    const clicks = [click(10), click(10.4, 0.505), click(10.8, 0.51)];
    expect(spans(generateAutoZoom(clicks, params(), 60))).toEqual([[9.5, 12]]);
  });

  it(`collapses at most ${MULTI_CLICK_MAX_COUNT} clicks into one`, () => {
    // Rapid repeated clicking: the fourth click starts a new multi-click and still extends the zoom.
    const clicks = [click(10), click(10.3), click(10.6), click(10.9)];
    expect(spans(generateAutoZoom(clicks, params(), 60))).toEqual([[9.5, 12.9]]);
  });

  it('does not collapse quick clicks at different spots or slow clicks at the same spot', () => {
    const farApart = [click(10, 0.2), click(10.2, 0.8)];
    expect(spans(generateAutoZoom(farApart, params(), 60))).toEqual([[9.5, 12.2]]);
    const slow = [click(10), click(10 + MULTI_CLICK_WINDOW_SECONDS + 0.2)];
    expect(spans(generateAutoZoom(slow, params(), 60))).toEqual([[9.5, 12.7]]);
  });

  it('ignores clicks outside the recorded area (6.6)', () => {
    expect(generateAutoZoom([click(10, 1.2, 0.5, true)], params(), 60)).toEqual([]);
    const mixed = [click(10), click(12, 1.2, 0.5, true)];
    expect(spans(generateAutoZoom(mixed, params(), 60))).toEqual([[9.5, 12]]);
  });

  it('ignores clicks before 0 or after the recording end', () => {
    expect(generateAutoZoom([click(-0.1), click(30.5), click(Number.NaN)], params(), 30)).toEqual([]);
  });

  it('clamps segments to the recording (6.3)', () => {
    expect(spans(generateAutoZoom([click(0), click(30, 0.8)], params(), 30))).toEqual([
      [0, 2],
      [29.5, 30],
    ]);
    expect(spans(generateAutoZoom([click(29)], params(), 30))).toEqual([[28.5, 30]]);
  });

  it('lengthens segments shorter than the minimum into free time', () => {
    const noRolls = params({ preRoll: 0, postRoll: 0 });
    expect(spans(generateAutoZoom([click(5)], noRolls, 30))).toEqual([[5, 5.5]]);
    const shortLead = params({ preRoll: 0.2, postRoll: 0 });
    expect(spans(generateAutoZoom([click(10)], shortLead, 10))).toEqual([[9.5, 10]]);
  });

  it('drops segments that cannot reach the minimum length', () => {
    // A 0.3 s recording has no room for any zoom segment.
    expect(generateAutoZoom([click(0.1)], params(), 0.3)).toEqual([]);
    // [2.1, 2.3] can only grow back to 2.0, where the previous segment ends: 0.3 s, dropped.
    const p = params({ mergeGap: 1, preRoll: 0, postRoll: 2 });
    expect(spans(generateAutoZoom([click(0), click(2.1, 0.8)], p, 2.3))).toEqual([[0, 2]]);
  });

  it('uses deterministic ids with an optional prefix', () => {
    const clicks = [click(10), click(20)];
    expect(generateAutoZoom(clicks, params(), 60).map((s) => s.id)).toEqual(['auto_9500', 'auto_19500']);
    expect(generateAutoZoom(clicks, params(), 60, { idPrefix: 'regen' }).map((s) => s.id)).toEqual([
      'regen_9500',
      'regen_19500',
    ]);
  });

  it('does not mutate its inputs', () => {
    const clicks = [click(12.6, 0.8), click(10), click(10.2), click(-1)];
    const p = params();
    const before = deepClone({ clicks, p });
    generateAutoZoom(deepFreeze(clicks), deepFreeze(p), 60);
    expect({ clicks, p }).toEqual(before);
  });

  it('produces segments that pass project validation', () => {
    const events: InputEvent[] = [0.2, 0.35, 1.1, 4.0, 4.2, 9.9, 13.5, 13.6, 13.7, 19.8].map((t, i) => ({
      t,
      type: 'down',
      button: 'left',
      x: (i % 3) * 0.3 + 0.1,
      y: 0.5,
      outside: i === 6,
    }));
    const segments = generateAutoZoom(clicksFromEvents(events), params(), 20);
    expect(segments.length).toBeGreaterThan(1);
    expect(parseProject(projectWith(20, segments))).toMatchObject({ ok: true });
  });

  it('property: output is sorted, non-overlapping, long enough, within bounds and auto', () => {
    const range = (min: number, max: number) => fc.double({ min, max, noNaN: true });
    const paramsArb: fc.Arbitrary<AutoZoomParams> = fc.record({
      enabled: fc.constant(true),
      mergeGap: range(0.5, 10),
      preRoll: range(0, 5),
      postRoll: range(0, 10),
      defaultScale: range(1.1, 5),
      enter: range(0.1, 2),
      exit: range(0.1, 2),
      easing: fc.constantFrom('linear', 'easeInOut', 'easeOut', 'spring'),
    });
    const scenarioArb = range(0.1, 120).chain((duration) =>
      fc.record({
        duration: fc.constant(duration),
        clicks: fc.array(
          fc.record({
            t: fc.oneof(range(-1, duration + 1), fc.constantFrom(0, duration)),
            x: fc.oneof(fc.constant(0.5), range(0, 1)),
            y: fc.oneof(fc.constant(0.5), range(0, 1)),
            outside: fc.boolean(),
          }),
          { maxLength: 40 },
        ),
      }),
    );

    assertProperty(
      fc.property(scenarioArb, paramsArb, ({ duration, clicks }, p) => {
        const segments = generateAutoZoom(clicks, p, duration);
        segments.forEach((s, i) => {
          expect(s.origin).toBe('auto');
          expect(s.focusMode).toBe('follow');
          expect(s.start).toBeGreaterThanOrEqual(0);
          expect(s.end).toBeLessThanOrEqual(duration);
          expect(s.end - s.start).toBeGreaterThanOrEqual(MIN_ZOOM_SEGMENT_SECONDS - 1e-9);
          const previous = segments[i - 1];
          if (previous !== undefined) expect(s.start).toBeGreaterThanOrEqual(previous.end);
        });
        expect(parseProject(projectWith(duration, segments))).toMatchObject({ ok: true });
      }),
    );
  });
});
