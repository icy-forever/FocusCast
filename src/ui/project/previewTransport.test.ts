import { describe, expect, it } from 'vitest';
import { createTimeMapper } from '../../domain/timeMapper';
import { seekSource, sourceAction } from './previewTransport';

describe('preview timeline navigation', () => {
  const mapper = createTimeMapper(12,
    [{ start: 0, end: 2 }, { start: 4, end: 5 }, { start: 10, end: 12 }],
    [{ start: 2, end: 3, speed: 2 }, { start: 5, end: 9, speed: 0.5 }]);
  it('lands on the first visible source frame and skips leading and internal cuts', () => {
    expect(seekSource(mapper, 0)).toBe(2);
    expect(sourceAction(mapper, 0)).toEqual({ type: 'seek', source: 2 });
    expect(sourceAction(mapper, 4.33)).toEqual({ type: 'seek', source: 5 });
    expect(seekSource(mapper, 1.5)).toBe(5);
    expect(sourceAction(mapper, 5)).toEqual({ type: 'frame', output: 1.5, speed: 0.5 });
  });
  it('stays on the last kept piece rather than showing a frame in the ending cut', () => {
    const t = seekSource(mapper, mapper.totalOutput());
    expect(t).toBeGreaterThan(9.9999);
    expect(t).toBeLessThan(10);
    expect(sourceAction(mapper, 10)).toEqual({ type: 'end' });
    expect(sourceAction(mapper, 15)).toEqual({ type: 'end' });
  });
  it('continues at the correct speed on both sides of a rate change', () => {
    expect(sourceAction(mapper, 2.5)).toEqual({ type: 'frame', output: 0.25, speed: 2 });
    expect(sourceAction(mapper, 3.5)).toEqual({ type: 'frame', output: 1, speed: 1 });
    expect(sourceAction(mapper, 6.5)).toEqual({ type: 'frame', output: 4.5, speed: 0.5 });
    expect(seekSource(mapper, 4.5)).toBe(6.5);
  });
  it('stops entirely if no kept footage remains', () => {
    const empty = createTimeMapper(10, [{ start: 0, end: 10 }], []);
    expect(sourceAction(empty, 3)).toEqual({ type: 'end' });
    expect(seekSource(empty, 0)).toBe(0);
  });
});
