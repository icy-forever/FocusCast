import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { generateAutoZoom, regenerateAutoZoom, type Click } from './autoZoom';
import {
  DEFAULT_STYLE,
  MIN_ZOOM_SEGMENT_SECONDS,
  createDefaultProject,
  parseProject,
  type AutoZoomParams,
  type CutRange,
  type ZoomSegment,
} from './model';
import { deepClone, deepFreeze } from './util/clone';

function params(overrides: Partial<AutoZoomParams> = {}): AutoZoomParams {
  return { ...DEFAULT_STYLE.autoZoom, ...overrides };
}

function click(t: number, x = 0.5, y = 0.5, outside = false): Click {
  return { t, x, y, outside };
}

function manual(id: string, start: number, end: number, overrides: Partial<ZoomSegment> = {}): ZoomSegment {
  return {
    id,
    start,
    end,
    scale: 3,
    focusMode: 'fixed',
    focus: { x: 0.25, y: 0.75 },
    enter: 0.4,
    exit: 0.8,
    easing: 'linear',
    origin: 'manual',
    ...overrides,
  };
}

/** An auto segment as a previous generation would have left it. */
function oldAuto(id: string, start: number, end: number): ZoomSegment {
  return { ...manual(id, start, end), scale: 4, focusMode: 'follow', origin: 'auto' };
}

/** [id, start, end] triples rounded to the microsecond, for readable float comparisons. */
function summary(segments: readonly ZoomSegment[]): [string, number, number][] {
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  return segments.map((s) => [s.id, round(s.start), round(s.end)]);
}

function projectWith(duration: number, zoomSegments: ZoomSegment[], cutRanges: CutRange[] = []) {
  const project = createDefaultProject({
    media: { screen: 'media/screen.mp4' },
    sourceFrame: { width: 1920, height: 1080 },
    duration,
    inputLogRef: 'events.jsonl',
  });
  project.zoomSegments = zoomSegments;
  project.cutRanges = cutRanges;
  return project;
}

describe('regenerateAutoZoom', () => {
  it('keeps manual segments with all their values and ids (6.7)', () => {
    const kept = manual('m1', 20, 23);
    const result = regenerateAutoZoom([kept], [click(10)], params(), 60);
    expect(summary(result)).toEqual([
      ['auto_9500', 9.5, 12],
      ['m1', 20, 23],
    ]);
    expect(result[1]).toEqual(kept);
  });

  it('replaces the previous auto segments with freshly generated ones (6.7)', () => {
    const existing = [oldAuto('auto_1000', 1, 3), manual('m1', 20, 23), oldAuto('auto_30000', 30, 32)];
    const result = regenerateAutoZoom(existing, [click(10)], params(), 60);
    expect(result).toEqual([generateAutoZoom([click(10)], params(), 60)[0], existing[1]]);
  });

  it('removes all auto segments when there are no usable clicks', () => {
    const existing = [oldAuto('auto_1000', 1, 3), manual('m1', 20, 23)];
    expect(regenerateAutoZoom(existing, [click(5, 1.2, 0.5, true)], params(), 60)).toEqual([existing[1]]);
  });

  it('returns only the manual segments when auto zoom is disabled (6.9)', () => {
    const existing = [oldAuto('auto_1000', 1, 3), manual('m1', 20, 23)];
    expect(regenerateAutoZoom(existing, [click(10)], params({ enabled: false }), 60)).toEqual([existing[1]]);
  });

  it('splits an auto segment around a manual one; both pieces keep the auto parameters (6.7)', () => {
    const m = manual('m1', 11, 12);
    // Clicks at 10 and 12.4 make one auto segment [9.5, 14.4].
    const result = regenerateAutoZoom([m], [click(10), click(12.4, 0.8)], params(), 60);
    expect(summary(result)).toEqual([
      ['auto_9500', 9.5, 11],
      ['m1', 11, 12],
      ['auto_12000', 12, 14.4],
    ]);
    for (const piece of [result[0], result[2]]) {
      expect(piece).toMatchObject({ scale: 2, focusMode: 'follow', enter: 0.6, exit: 0.6, easing: 'easeInOut', origin: 'auto' });
      expect(piece).not.toHaveProperty('focus');
    }
  });

  it('cuts an auto segment around several manual segments', () => {
    const existing = [manual('m1', 10, 11), manual('m2', 12, 12.5)];
    // Clicks at 10.5 and 13 make one auto segment [10, 15].
    const result = regenerateAutoZoom(existing, [click(10.5), click(13, 0.8)], params(), 60);
    expect(summary(result)).toEqual([
      ['m1', 10, 11],
      ['auto_11000', 11, 12],
      ['m2', 12, 12.5],
      ['auto_12500', 12.5, 15],
    ]);
  });

  it('drops pieces shorter than 0.5 s after removing the overlap (6.8)', () => {
    // [9.5, 12] minus [9.8, 11.7] leaves [9.5, 9.8] and [11.7, 12], both 0.3 s.
    const m = manual('m1', 9.8, 11.7);
    expect(regenerateAutoZoom([m], [click(10)], params(), 60)).toEqual([m]);
  });

  it('drops an auto segment that a manual segment covers completely', () => {
    const m = manual('m1', 9, 13);
    expect(regenerateAutoZoom([m], [click(10)], params(), 60)).toEqual([m]);
  });

  it('keeps pieces exactly 0.5 s long (6.8)', () => {
    // [9.5, 12] minus [10, 11.5] leaves [9.5, 10] and [11.5, 12].
    const result = regenerateAutoZoom([manual('m1', 10, 11.5)], [click(10)], params(), 60);
    expect(summary(result)).toEqual([
      ['auto_9500', 9.5, 10],
      ['m1', 10, 11.5],
      ['auto_11500', 11.5, 12],
    ]);
    expect(result.every((s) => s.end - s.start >= MIN_ZOOM_SEGMENT_SECONDS)).toBe(true);
  });

  it('sorts manual segments given out of order together with the new pieces', () => {
    const existing = [manual('m2', 30, 31), manual('m1', 11, 12)];
    const result = regenerateAutoZoom(existing, [click(10)], params(), 60);
    expect(summary(result)).toEqual([
      ['auto_9500', 9.5, 11],
      ['m1', 11, 12],
      ['m2', 30, 31],
    ]);
  });

  it('avoids ids taken by manual segments and reserved ids', () => {
    const m = manual('auto_9500', 11, 12);
    const result = regenerateAutoZoom([m], [click(10), click(12.4, 0.8)], params(), 60, {
      reservedIds: new Set(['auto_12000', 'auto_12000_2']),
    });
    expect(result.map((s) => s.id)).toEqual(['auto_9500_2', 'auto_9500', 'auto_12000_3']);
  });

  it('may reuse the ids of the auto segments it replaces, even when they are reserved', () => {
    const existing = [oldAuto('auto_9500', 9.5, 12)];
    const result = regenerateAutoZoom(existing, [click(10)], params(), 60, { reservedIds: new Set(['auto_9500']) });
    expect(result.map((s) => s.id)).toEqual(['auto_9500']);
  });

  it('uses the id prefix option', () => {
    const result = regenerateAutoZoom([], [click(10)], params(), 60, { idPrefix: 'regen' });
    expect(result.map((s) => s.id)).toEqual(['regen_9500']);
  });

  it('is idempotent', () => {
    const existing = [oldAuto('auto_1000', 1, 3), manual('m1', 11, 12), manual('m2', 20, 22)];
    const clicks = [click(10), click(12.4, 0.8), click(21), click(40)];
    const reservedIds = new Set(['auto_12000']);
    const once = regenerateAutoZoom(existing, clicks, params(), 60, { reservedIds });
    expect(regenerateAutoZoom(once, clicks, params(), 60, { reservedIds })).toEqual(once);
    // Passing every id of the project, including the zoom track's own, gives the same result.
    const allIds = new Set([...reservedIds, ...once.map((s) => s.id)]);
    expect(regenerateAutoZoom(once, clicks, params(), 60, { reservedIds: allIds })).toEqual(once);
  });

  it('does not mutate its inputs and returns copies of the manual segments', () => {
    const existing = [oldAuto('auto_1000', 1, 3), manual('m1', 11, 12)];
    const clicks = [click(12.4, 0.8), click(10), click(-1)];
    const p = params();
    const reservedIds = new Set(['auto_12000']);
    const before = deepClone({ existing, clicks, p });
    const result = regenerateAutoZoom(deepFreeze(existing), deepFreeze(clicks), deepFreeze(p), 60, { reservedIds });
    expect({ existing, clicks, p }).toEqual(before);
    expect([...reservedIds]).toEqual(['auto_12000']);
    const copy = result.find((s) => s.id === 'm1');
    expect(copy).toEqual(existing[1]);
    expect(copy).not.toBe(existing[1]);
    expect(copy?.focus).not.toBe(existing[1]?.focus);
  });

  it('produces a zoom track that passes project validation with ids unique across tracks', () => {
    const cutRanges: CutRange[] = [{ id: 'auto_12000', start: 40, end: 41 }];
    const zoom = regenerateAutoZoom(
      [manual('m1', 11, 12), manual('m2', 20, 22)],
      [click(10), click(12.4, 0.8), click(21)],
      params(),
      60,
      { reservedIds: new Set(cutRanges.map((c) => c.id)) },
    );
    expect(zoom.length).toBeGreaterThan(2);
    expect(parseProject(projectWith(60, zoom, cutRanges))).toMatchObject({ ok: true });
  });

  it('property: manual kept, no overlap, pieces long enough, ids unique, valid and idempotent', () => {
    // Times on a 0.1 s grid so that new pieces often start where reserved ids point.
    const tick = (maxTicks: number) => fc.integer({ min: 0, max: maxTicks }).map((k) => k / 10);
    const scenarioArb = fc.integer({ min: 10, max: 1200 }).chain((ticks) => {
      const duration = ticks / 10;
      return fc.record({
        duration: fc.constant(duration),
        boundaries: fc.uniqueArray(fc.integer({ min: 0, max: ticks }), { maxLength: 12 }),
        oldAutos: fc.array(
          tick(ticks - 5).map((start) => oldAuto(`auto_${Math.round(start * 1000)}`, start, start + 0.5)),
          { maxLength: 3 },
        ),
        clicks: fc.array(
          fc.record({
            t: tick(ticks),
            x: fc.oneof(fc.constant(0.5), fc.double({ min: 0, max: 1, noNaN: true })),
            y: fc.constant(0.5),
            outside: fc.boolean(),
          }),
          { maxLength: 30 },
        ),
        reserved: fc.array(tick(ticks).map((t) => `auto_${Math.round(t * 1000)}`), { maxLength: 20 }),
        params: fc.record({
          enabled: fc.boolean(),
          mergeGap: fc.constantFrom(0.5, 1, 2.5, 5),
          preRoll: fc.constantFrom(0, 0.5, 1),
          postRoll: fc.constantFrom(0.5, 2, 3),
        }),
      });
    });

    assertProperty(
      fc.property(scenarioArb, (s) => {
        // Pair up sorted boundaries into sorted, non-overlapping manual segments of at least 0.5 s.
        const points = [...s.boundaries].sort((a, b) => a - b).map((k) => k / 10);
        const manuals: ZoomSegment[] = [];
        for (let i = 0; i + 1 < points.length; i += 2) {
          const start = points[i] ?? 0;
          const end = points[i + 1] ?? 0;
          if (end - start < MIN_ZOOM_SEGMENT_SECONDS) continue;
          manuals.push(manual(`m${i}`, start, end, { focusMode: i % 4 === 0 ? 'fixed' : 'follow' }));
        }
        const existing = [...s.oldAutos, ...manuals];
        const p = params(s.params);
        // In a valid project the ids of other tracks never match ids on the zoom track.
        const oldAutoIds = new Set(s.oldAutos.map((seg) => seg.id));
        const reservedIds = new Set(s.reserved.filter((id) => !oldAutoIds.has(id)));

        const result = regenerateAutoZoom(existing, s.clicks, p, s.duration, { reservedIds });

        const resultManual = result.filter((seg) => seg.origin === 'manual');
        expect(resultManual).toEqual(manuals);
        const pieces = result.filter((seg) => seg.origin === 'auto');
        if (!p.enabled) expect(pieces).toEqual([]);
        for (const piece of pieces) {
          expect(piece.end - piece.start).toBeGreaterThanOrEqual(MIN_ZOOM_SEGMENT_SECONDS - 1e-9);
          expect(reservedIds.has(piece.id)).toBe(false);
          for (const m of manuals) expect(piece.end <= m.start || piece.start >= m.end).toBe(true);
        }
        result.forEach((seg, i) => {
          const previous = result[i - 1];
          if (previous !== undefined) expect(seg.start).toBeGreaterThanOrEqual(previous.end);
        });
        expect(new Set(result.map((seg) => seg.id)).size).toBe(result.length);

        // Reserved ids belong to another track (cut ranges here); ids must be unique project-wide.
        const cutRanges = [...reservedIds].map((id) => ({ id, start: 0, end: s.duration }));
        expect(parseProject(projectWith(s.duration, result, cutRanges))).toMatchObject({ ok: true });

        expect(regenerateAutoZoom(result, s.clicks, p, s.duration, { reservedIds })).toEqual(result);
      }),
    );
  });
});
