import { describe, expect, it } from 'vitest';
import { clampViewport, computeLayout, sceneTransform } from '../../domain/layout';
import { DEFAULT_STYLE } from '../../domain/model';
import { fc } from '../../shared/testing/pbt';
import { applyMat3, mipLevelCount, mipLevelForScale, pxToClipMatrix, sceneToClipMatrix } from './transform';

const expectPoint = (actual: [number, number], expected: [number, number]) => {
  expect(actual[0]).toBeCloseTo(expected[0], 5);
  expect(actual[1]).toBeCloseTo(expected[1], 5);
};

describe('pxToClipMatrix', () => {
  it('maps the canvas (bottom-up rows) with top-left px to clip (-1, 1)', () => {
    const m = pxToClipMatrix({ width: 1920, height: 1080, flipY: true });
    expectPoint(applyMat3(m, 0, 0), [-1, 1]);
    expectPoint(applyMat3(m, 1920, 1080), [1, -1]);
    expectPoint(applyMat3(m, 960, 540), [0, 0]);
  });

  it('maps offscreen targets (top-down rows) with top-left px to clip (-1, -1)', () => {
    const m = pxToClipMatrix({ width: 480, height: 270, flipY: false });
    expectPoint(applyMat3(m, 0, 0), [-1, -1]);
    expectPoint(applyMat3(m, 480, 270), [1, 1]);
  });
});

describe('sceneToClipMatrix', () => {
  const layout = computeLayout(
    { aspect: '16:9', sourceFrame: { width: 2560, height: 1440 }, crop: { top: 0, bottom: 0, left: 0, right: 0 }, frame: DEFAULT_STYLE.frame },
    1080,
  );
  const target = { width: 1920, height: 1080, flipY: true };
  const toClip = (x: number, y: number): [number, number] => [(x / 1920) * 2 - 1, 1 - (y / 1080) * 2];

  it('maps Content_Rect corners exactly at the identity viewport', () => {
    const m = sceneToClipMatrix(sceneTransform({ cx: 0.5, cy: 0.5, scale: 1 }, layout, 'whole'), target);
    const r = layout.contentRect;
    expectPoint(applyMat3(m, r.x, r.y), toClip(r.x, r.y));
    expectPoint(applyMat3(m, r.x + r.w, r.y + r.h), toClip(r.x + r.w, r.y + r.h));
  });

  it('maps Content_Rect corners through the zoomed scene transform', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 5, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (scale, cx, cy) => {
          const v = clampViewport({ cx, cy, scale }, layout, 'whole');
          const st = sceneTransform(v, layout, 'whole');
          const m = sceneToClipMatrix(st, target);
          const r = layout.contentRect;
          for (const [x, y] of [
            [r.x, r.y],
            [r.x + r.w, r.y + r.h],
          ] as const) {
            const [ex, ey] = toClip(x * st.scale + st.tx, y * st.scale + st.ty);
            const [ax, ay] = applyMat3(m, x, y);
            if (Math.abs(ax - ex) > 1e-5 || Math.abs(ay - ey) > 1e-5) return false;
          }
          return true;
        },
      ),
    );
  });

  it('keeps the viewport center on the canvas center', () => {
    const v = clampViewport({ cx: 0.3, cy: 0.6, scale: 2.5 }, layout, 'whole');
    const m = sceneToClipMatrix(sceneTransform(v, layout, 'whole'), target);
    const r = layout.contentRect;
    expectPoint(applyMat3(m, r.x + v.cx * r.w, r.y + v.cy * r.h), [0, 0]);
  });
});

describe('mipLevelForScale', () => {
  it.each([
    [5, 0],
    [1, 0],
    [0.9, 0],
    [0.66, 0],
    [0.5, 1],
    [0.45, 1],
    [0.26, 1],
    [0.25, 2],
    [0.1, 3],
  ])('scale %s → level %s', (scale, level) => {
    expect(mipLevelForScale(scale, 12)).toBe(level);
  });

  it('never exceeds the last level and leaves at most 2:1 minification', () => {
    expect(mipLevelForScale(0.001, 3)).toBe(3);
    fc.assert(
      fc.property(fc.double({ min: 0.002, max: 0.999, noNaN: true }), (scale) => {
        const residual = scale * 2 ** mipLevelForScale(scale, 20);
        return residual > 0.5 - 1e-9 && residual <= 1 + 1e-9;
      }),
    );
  });

  it('falls back to level 0 for non-positive or invalid scales', () => {
    expect(mipLevelForScale(0, 10)).toBe(0);
    expect(mipLevelForScale(Number.NaN, 10)).toBe(0);
  });
});

describe('mipLevelCount', () => {
  it('counts a full chain', () => {
    expect(mipLevelCount(1, 1)).toBe(1);
    expect(mipLevelCount(2560, 1440)).toBe(12);
    expect(mipLevelCount(3840, 2160)).toBe(12);
    expect(mipLevelCount(4096, 16)).toBe(13);
  });
});
