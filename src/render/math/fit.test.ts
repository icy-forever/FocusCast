import { describe, expect, it } from 'vitest';
import { fc } from '../../shared/testing/pbt';
import { coverFitUv, cropUvRect } from './fit';

describe('coverFitUv', () => {
  it('crops the sides of a wider image', () => {
    // 2:1 image on a 1:1 target: the middle half of the width is visible.
    expect(coverFitUv({ width: 2000, height: 1000 }, { width: 500, height: 500 })).toEqual({
      scaleU: 0.5,
      scaleV: 1,
      offsetU: 0.25,
      offsetV: 0,
    });
  });

  it('crops top and bottom of a taller image', () => {
    const t = coverFitUv({ width: 1080, height: 1920 }, { width: 1920, height: 1080 });
    expect(t.scaleU).toBe(1);
    expect(t.scaleV).toBeCloseTo((1080 / 1920) ** 2, 12);
    expect(t.offsetV).toBeCloseTo((1 - t.scaleV) / 2, 12);
  });

  it('is the identity for equal aspect ratios', () => {
    expect(coverFitUv({ width: 3840, height: 2160 }, { width: 1920, height: 1080 })).toEqual({
      scaleU: 1,
      scaleV: 1,
      offsetU: 0,
      offsetV: 0,
    });
  });

  it('shows a centered window of the image with the target aspect ratio, never past its edges', () => {
    const dim = fc.integer({ min: 1, max: 8000 });
    fc.assert(
      fc.property(dim, dim, dim, dim, (iw, ih, tw, th) => {
        const t = coverFitUv({ width: iw, height: ih }, { width: tw, height: th });
        const visibleAspect = (t.scaleU * iw) / (t.scaleV * ih);
        const eps = 1e-9;
        return (
          Math.abs(visibleAspect / (tw / th) - 1) < 1e-9 &&
          t.offsetU >= -eps &&
          t.offsetV >= -eps &&
          t.offsetU + t.scaleU <= 1 + eps &&
          t.offsetV + t.scaleV <= 1 + eps &&
          Math.abs(t.offsetU + t.scaleU / 2 - 0.5) < eps &&
          Math.abs(t.offsetV + t.scaleV / 2 - 0.5) < eps &&
          (Math.abs(t.scaleU - 1) < eps || Math.abs(t.scaleV - 1) < eps)
        );
      }),
    );
  });
});

describe('cropUvRect', () => {
  it('is the full texture without crop', () => {
    expect(cropUvRect({ top: 0, bottom: 0, left: 0, right: 0 })).toEqual({ u0: 0, v0: 0, u1: 1, v1: 1 });
  });

  it('removes each edge fraction (v grows downward, so top is v0)', () => {
    expect(cropUvRect({ top: 0.1, bottom: 0.2, left: 0.05, right: 0.25 })).toEqual({
      u0: 0.05,
      v0: 0.1,
      u1: 0.75,
      v1: 0.8,
    });
  });
});
