import { describe, expect, it } from 'vitest';
import { createScreenTiming } from './screenTiming';

describe('screen media ↔ project Source_Time', () => {
  it('removes the first run’s stop tail and starts resumed playback at the next file position', () => {
    const timing = createScreenTiming([
      { mediaStart: 0, mediaDuration: 1.2, sourceTimeStart: 0 },
      { mediaStart: 1.2, mediaDuration: 1, sourceTimeStart: 1 },
    ]);
    expect(timing.toMedia(1)).toBe(1.2);
    expect(timing.fromMedia(1.05)).toEqual({ sourceTime: 1, skipToSource: 1 });
    expect(timing.fromMedia(1.7).sourceTime).toBeCloseTo(1.5);
    expect(timing.toMedia(1.5)).toBeCloseTo(1.7);
  });
  it('skips buffered frames even if the preceding run ends a fraction of a frame early', () => {
    const timing = createScreenTiming([
      { mediaStart: 0.2, mediaDuration: 0.99, sourceTimeStart: 0 },
      { mediaStart: 1.5, mediaDuration: 1, sourceTimeStart: 1 },
    ]);
    expect(timing.toMedia(0)).toBe(0.2);
    expect(timing.fromMedia(1.25)).toEqual({ sourceTime: 1, skipToSource: 1 });
    expect(timing.toMedia(1)).toBe(1.5);
  });
  it('preserves playback of legacy projects and treats unusable manifests as identity', () => {
    expect(createScreenTiming().toMedia(0.2)).toBe(0.2);
    expect(createScreenTiming([{ mediaStart: 0, mediaDuration: -1, sourceTimeStart: 0 }]).fromMedia(0.2)).toEqual({ sourceTime: 0.2 });
  });
});
