import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { createTimeMapper } from './timeMapper';
import { addManualZoom, changeZoomSpan, snapTimelineTime, timelineSpan } from './zoomEdits';

describe('manual zoom and edit geometry', () => {
  const a = addManualZoom([], 1, 10, 'a')!;
  const b = addManualZoom(a, 6, 10, 'b')!;
  it('adds a 3 s manual shot, clips to room and rejects gaps below 0.5 s', () => {
    expect(a[0]).toMatchObject({ start: 1, end: 4, origin: 'manual', scale: 2 });
    expect(addManualZoom(b, 4.2, 10, 'c')?.[1]).toMatchObject({ start: 4.2, end: 6 });
    expect(addManualZoom(b, 5.6, 10, 'c')).toBeNull();
  });
  it('edits without crossing neighbors or making invalid short segments', () => {
    assertProperty(fc.property(fc.constantFrom('move', 'start', 'end'), fc.integer({ min: -500, max: 1500 }), (mode, target) => {
      const set = changeZoomSpan(b, 'a', mode, target / 100, 10);
      expect(set[0]!.start).toBeGreaterThanOrEqual(0);
      expect(set[0]!.end - set[0]!.start).toBeGreaterThanOrEqual(0.5);
      expect(set[0]!.end).toBeLessThanOrEqual(set[1]!.start);
      expect(b[0]!.start).toBe(1);
    }));
  });
  it('hides cut-only spans and snaps within 8 px unless ignored', () => {
    const t = createTimeMapper(10, [{ start: 4, end: 6 }], [{ start: 2, end: 3, speed: 2 }]);
    expect(timelineSpan(t, 4.2, 5.6)).toBeNull();
    expect(timelineSpan(t, 3.5, 6.5)).toEqual({ start: 3, end: 4 });
    expect(snapTimelineTime(1.079, [1], 100, false)).toBe(1);
    expect(snapTimelineTime(1.079, [1], 100, true)).toBe(1.079);
  });
});
