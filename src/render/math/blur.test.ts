import { describe, expect, it } from 'vitest';
import { fc } from '../../shared/testing/pbt';
import {
  BACKGROUND_BLUR_MAX_SIGMA,
  backgroundBlurSigmaPx,
  blurDownscale,
  gaussianHalfKernel,
  linearSampledTaps,
  MAX_BLUR_PAIRS,
} from './blur';

const sigmaArb = fc.double({ min: 0.3, max: 80, noNaN: true });

describe('backgroundBlurSigmaPx', () => {
  it('maps 0–100% to σ of 0–3% of the Canvas short edge', () => {
    expect(backgroundBlurSigmaPx(0, { width: 1920, height: 1080 })).toBe(0);
    expect(backgroundBlurSigmaPx(1, { width: 1920, height: 1080 })).toBeCloseTo(1080 * BACKGROUND_BLUR_MAX_SIGMA, 12);
    expect(backgroundBlurSigmaPx(0.5, { width: 1080, height: 1920 })).toBeCloseTo(1080 * 0.015, 12);
    expect(backgroundBlurSigmaPx(2, { width: 100, height: 100 })).toBeCloseTo(3, 12);
  });
});

describe('gaussianHalfKernel', () => {
  it('weights of the full kernel sum to 1', () => {
    fc.assert(
      fc.property(sigmaArb, (sigma) => {
        const w = gaussianHalfKernel(sigma);
        const total = w.reduce((sum, x, i) => sum + (i === 0 ? x : 2 * x), 0);
        return Math.abs(total - 1) < 1e-12 && w.every((x, i) => i === 0 || x <= (w[i - 1] ?? 1));
      }),
    );
  });

  it('extends to ±3σ', () => {
    expect(gaussianHalfKernel(4).length).toBe(13);
  });
});

describe('linearSampledTaps', () => {
  it('center + 2·Σ weights = 1', () => {
    fc.assert(
      fc.property(sigmaArb, (sigma) => {
        const t = linearSampledTaps(sigma);
        const total = t.center + 2 * t.weights.reduce((a, b) => a + b, 0);
        return Math.abs(total - 1) < 1e-12;
      }),
    );
  });

  it('gives exactly the discrete convolution on a bilinearly sampled signal', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 200 }),
        (sigma, values) => {
          const at = (i: number) => values[Math.min(Math.max(i, 0), values.length - 1)] ?? 0;
          const bilinear = (x: number) => {
            const i = Math.floor(x);
            return at(i) + (at(i + 1) - at(i)) * (x - i);
          };
          const c = Math.floor(values.length / 2);
          const w = gaussianHalfKernel(sigma);
          const discrete = w.reduce((sum, wi, i) => sum + wi * (i === 0 ? at(c) : at(c + i) + at(c - i)), 0);
          const t = linearSampledTaps(sigma);
          const fast = t.offsets.reduce(
            (sum, o, i) => sum + (t.weights[i] ?? 0) * (bilinear(c + o) + bilinear(c - o)),
            t.center * at(c),
          );
          return Math.abs(discrete - fast) < 1e-9;
        },
      ),
    );
  });

  it('halves the number of fetches', () => {
    const t = linearSampledTaps(8);
    expect(gaussianHalfKernel(8).length).toBe(25);
    expect(t.offsets.length).toBe(12);
    t.offsets.forEach((o, i) => {
      expect(o).toBeGreaterThanOrEqual(2 * i + 1);
      expect(o).toBeLessThanOrEqual(2 * i + 2);
    });
  });
});

describe('blurDownscale', () => {
  it('uses full resolution for small σ and half or quarter for large σ', () => {
    expect(blurDownscale(1)).toBe(1);
    expect(blurDownscale(5.9)).toBe(1);
    expect(blurDownscale(6)).toBe(2);
    expect(blurDownscale(12)).toBe(4);
    expect(blurDownscale(1080 * 0.03)).toBe(4);
  });

  it('keeps σ ≥ 3 texels after shrinking and the tap count within the shader limit', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.5, max: 400, noNaN: true }), (sigma) => {
        const d = blurDownscale(sigma);
        const pairs = linearSampledTaps(sigma / d).offsets.length;
        return Number.isInteger(Math.log2(d)) && (d === 1 || sigma / d >= 3) && pairs <= MAX_BLUR_PAIRS;
      }),
    );
  });
});
