import { expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { generateAutoZoom, type Click } from './autoZoom';
import { desktopToCapture } from './coords';
import { computeLayout } from './layout';
import { createDefaultStyle } from './model';

it('keeps a synthetic high-DPI logical hook aligned to equivalent physical coordinates (Property 18)', () => {
  const dim = fc.integer({ min: 100, max: 5000 });
  const coords = fc.integer({ min: -6000, max: 6000 });
  assertProperty(fc.property(fc.record({ x: coords, y: coords, width: dim, height: dim }),
    fc.constantFrom(1, 1.25, 1.5, 1.75, 2, 2.25), fc.integer({ min: -250, max: 1250 }),
    fc.integer({ min: -250, max: 1250 }), (rect, dpi, m, n) => {
      // Non-boundary fractions avoid classifying sub-ulp differences at an exact edge.
      const x = (m + .5) / 1000, y = (n + .5) / 1000;
      const physical = { x: rect.x + rect.width * x, y: rect.y + rect.height * y };
      const a = desktopToCapture(physical, rect, 1);
      const b = desktopToCapture({ x: physical.x / dpi, y: physical.y / dpi }, rect, dpi);
      expect(a.x).toBeCloseTo(b.x, 10); expect(a.y).toBeCloseTo(b.y, 10);
      expect(a.outside).toBe(b.outside);
      expect(b.outside).toBe(x < 0 || y < 0 || x > 1 || y > 1);
    }));
});

it('groups synthetic click sequences consistently with the configured gap (Property 1)', () => {
  const style = { ...createDefaultStyle().autoZoom, mergeGap: 2.5, preRoll: .1, postRoll: .64 };
  assertProperty(fc.property(fc.array(fc.integer({ min: 9, max: 49 }), { minLength: 1, maxLength: 36 }), (intervals) => {
    const expected: Array<{start: number; end: number}> = [];
    const clicks: Click[] = [];
    let tick = 10;
    for (const length of intervals) {
      tick += length;
      const t = tick / 10;
      clicks.push({ t, x: .4, y: .6, outside: false });
      if (expected.length === 0 || length > 25) expected.push({ start: t - style.preRoll, end: t + style.postRoll });
      else expected.at(-1)!.end = t + style.postRoll;
    }
    const actual = generateAutoZoom([...clicks].reverse(), style, tick / 10 + 2);
    expect(actual).toHaveLength(expected.length);
    actual.forEach((s, i) => {
      expect(s.start).toBeCloseTo(expected[i]!.start, 9);
      expect(s.end).toBeCloseTo(expected[i]!.end, 9);
    });
  }));
});

it('keeps normalized layout and padding stable across short-edge sizes (Property 17)', () => {
  const dims = fc.integer({ min: 240, max: 5800 });
  assertProperty(fc.property(dims, dims, fc.integer({ min: 0, max: 200 }),
    fc.constantFrom('16:9', '9:16', '1:1', '4:3', 'original') , (width, height, p, aspect) => {
      const frame = { ...createDefaultStyle().frame, padding: p / 1000 };
      const input = { aspect, sourceFrame: { width, height }, crop: { top: 0, bottom: 0, left: 0, right: 0 }, frame } as const;
      const a = computeLayout(input, 720), b = computeLayout(input, 1440);
      expect(Math.abs(b.canvas.width - 2 * a.canvas.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(b.canvas.height - 2 * a.canvas.height)).toBeLessThanOrEqual(2);
      for (const k of ['x', 'y', 'w', 'h'] as const) {
        expect(Math.abs(b.contentRect[k] - 2 * a.contentRect[k])).toBeLessThanOrEqual(3);
      }
      // The renderer rounds the long axis to even pixels. Validate the shape ratio rather than
      // demanding mathematical equality in pixels for arbitrary original capture ratios.
      const radius = (x: typeof a) => x.cornerRadiusPx / Math.min(x.contentRect.w, x.contentRect.h);
      expect(radius(b)).toBeCloseTo(radius(a), 11);
      expect(radius(b)).toBeCloseTo(frame.cornerRadius, 11);
    }));
});
