import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { IDENTITY_VIEWPORT, type Viewport } from './camera/types';
import {
  RESOLUTION_TIERS,
  canvasSize,
  canvasToSource,
  clampViewport,
  computeLayout,
  layoutInputFromProject,
  sceneTransform,
  sourceToCanvas,
  visibleSourceRect,
  type Layout,
  type LayoutInput,
  type ResolutionTier,
  type ZoomMode,
} from './layout';
import { createDefaultProject, deepEqual, type AspectRatio, type Crop, type FrameStyle } from './model';
import { deepClone } from './util/clone';

const NO_CROP: Crop = { top: 0, bottom: 0, left: 0, right: 0 };
const MODES: readonly ZoomMode[] = ['whole', 'content'];
const ASPECTS: readonly AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', 'original'];

function frame(padding: number, overrides: Partial<FrameStyle> = {}): FrameStyle {
  return { padding, cornerRadius: 0, shadow: { blur: 0, opacity: 0, offsetX: 0, offsetY: 0 }, ...overrides };
}

function input(
  aspect: AspectRatio,
  width: number,
  height: number,
  padding = 0,
  crop: Crop = NO_CROP,
): LayoutInput {
  return { aspect, sourceFrame: { width, height }, crop, frame: frame(padding) };
}

/** Content_Rect lies inside the padded area, touches it on one axis, is centered and keeps the aspect. */
function expectFitsCentered(layout: Layout, padding: number): void {
  const { canvas, contentRect: r } = layout;
  const pad = padding * Math.min(canvas.width, canvas.height);
  expect(r.x).toBeGreaterThanOrEqual(pad - 1e-9);
  expect(r.y).toBeGreaterThanOrEqual(pad - 1e-9);
  expect(r.x + r.w).toBeLessThanOrEqual(canvas.width - pad + 1e-9);
  expect(r.y + r.h).toBeLessThanOrEqual(canvas.height - pad + 1e-9);
  const touches = Math.abs(r.w - (canvas.width - 2 * pad)) < 1e-9 || Math.abs(r.h - (canvas.height - 2 * pad)) < 1e-9;
  expect(touches).toBe(true);
  expect(r.x + r.w / 2).toBeCloseTo(canvas.width / 2, 9);
  expect(r.y + r.h / 2).toBeCloseTo(canvas.height / 2, 9);
  expect(r.w / r.h).toBeCloseTo(layout.sourceAspect, 9);
}

function expectPointClose(actual: { x: number; y: number }, expected: { x: number; y: number }, digits = 9): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

describe('canvasSize', () => {
  const EXPECTED: Record<Exclude<AspectRatio, 'original'>, Record<ResolutionTier, [number, number]>> = {
    '16:9': { 720: [1280, 720], 1080: [1920, 1080], 1440: [2560, 1440], 2160: [3840, 2160] },
    '9:16': { 720: [720, 1280], 1080: [1080, 1920], 1440: [1440, 2560], 2160: [2160, 3840] },
    '1:1': { 720: [720, 720], 1080: [1080, 1080], 1440: [1440, 1440], 2160: [2160, 2160] },
    '4:3': { 720: [960, 720], 1080: [1440, 1080], 1440: [1920, 1440], 2160: [2880, 2160] },
  };
  const cases = Object.entries(EXPECTED).flatMap(([aspect, byTier]) =>
    RESOLUTION_TIERS.map((tier) => ({ aspect: aspect as AspectRatio, tier, size: byTier[tier] })),
  );

  it.each(cases)('$aspect at $tier is $size', ({ aspect, tier, size }) => {
    // The source size only matters for 'original'.
    expect(canvasSize(aspect, { width: 1234, height: 567 }, tier)).toEqual({ width: size[0], height: size[1] });
  });

  it("uses the cropped source aspect for 'original'", () => {
    // 2560×1440 with 10% cropped left and right: 2048×1440.
    const cropped = computeLayout(input('original', 2560, 1440, 0, { ...NO_CROP, left: 0.1, right: 0.1 }), 1080);
    expect(cropped.canvas).toEqual({ width: 1536, height: 1080 });
    expect(cropped.sourceSize.width).toBeCloseTo(2048, 9);
    expect(cropped.sourceSize.height).toBe(1440);
    // 2560×1296 after a 5% top and bottom crop: 1080 × 1.9753 = 2133.3, rounded to even 2134.
    const banded = computeLayout(input('original', 2560, 1440, 0, { ...NO_CROP, top: 0.05, bottom: 0.05 }), 1080);
    expect(banded.canvas).toEqual({ width: 2134, height: 1080 });
    // Portrait source: the width is the short edge.
    expect(canvasSize('original', { width: 1080, height: 1920 }, 720)).toEqual({ width: 720, height: 1280 });
  });

  it('always gives even integer sizes with the exact short edge', () => {
    const sources = [
      { width: 1366, height: 768 },
      { width: 1001, height: 999 },
      { width: 333, height: 1000 },
      { width: 1440.6, height: 811.3 },
    ];
    for (const source of sources) {
      for (const aspect of ASPECTS) {
        for (const tier of RESOLUTION_TIERS) {
          const { width, height } = canvasSize(aspect, source, tier);
          expect(Number.isInteger(width / 2) && Number.isInteger(height / 2)).toBe(true);
          expect(Math.min(width, height)).toBe(tier);
        }
      }
    }
  });

  it('rejects a short edge that is not a positive even integer', () => {
    for (const bad of [0, -2, 1081, 1080.5, Number.NaN]) {
      expect(() => canvasSize('16:9', { width: 16, height: 9 }, bad)).toThrow(RangeError);
    }
  });
});

describe('computeLayout', () => {
  it('fits a wide source into a portrait canvas', () => {
    const noPad = computeLayout(input('9:16', 1920, 1080, 0), 1080);
    expect(noPad.canvas).toEqual({ width: 1080, height: 1920 });
    expect(noPad.contentRect).toEqual({ x: 0, y: 656.25, w: 1080, h: 607.5 });
    expectFitsCentered(noPad, 0);

    const maxPad = computeLayout(input('9:16', 1920, 1080, 0.25), 1080);
    expect(maxPad.contentRect).toEqual({ x: 270, y: 808.125, w: 540, h: 303.75 });
    expectFitsCentered(maxPad, 0.25);
  });

  it('fits a tall source into a landscape canvas', () => {
    const noPad = computeLayout(input('16:9', 1080, 1920, 0), 1080);
    expect(noPad.contentRect).toEqual({ x: 656.25, y: 0, w: 607.5, h: 1080 });
    expectFitsCentered(noPad, 0);

    const maxPad = computeLayout(input('16:9', 1080, 1920, 0.25), 1080);
    expect(maxPad.contentRect).toEqual({ x: 808.125, y: 270, w: 303.75, h: 540 });
    expectFitsCentered(maxPad, 0.25);
  });

  it('fills the canvas when aspects match and there is no padding', () => {
    const layout = computeLayout(input('16:9', 2560, 1440, 0), 1440);
    expect(layout.contentRect).toEqual({ x: 0, y: 0, w: 2560, h: 1440 });
  });

  it('derives corner radius and shadow from relative style values', () => {
    const layout = computeLayout(
      {
        ...input('16:9', 1920, 1080),
        frame: frame(0.1, { cornerRadius: 0.05, shadow: { blur: 0.04, opacity: 0.5, offsetX: 0.01, offsetY: -0.02 } }),
      },
      1080,
    );
    // Padding 108 px leaves 1704×864; a 16:9 picture is height-limited at 1536×864.
    expect(layout.contentRect).toEqual({ x: 192, y: 108, w: 1536, h: 864 });
    expect(layout.cornerRadiusPx).toBeCloseTo(0.05 * 864, 9);
    expect(layout.shadow.blurPx).toBeCloseTo(0.04 * 1080, 9);
    expect(layout.shadow.offsetXPx).toBeCloseTo(0.01 * 1080, 9);
    expect(layout.shadow.offsetYPx).toBeCloseTo(-0.02 * 1080, 9);
    expect(layout.shadow.opacity).toBe(0.5);
  });

  it('scales proportionally between resolutions (Requirement 15.6)', () => {
    const styled = (base: LayoutInput): LayoutInput => ({
      ...base,
      frame: frame(0.08, { cornerRadius: 0.03, shadow: { blur: 0.05, opacity: 0.4, offsetX: 0.01, offsetY: 0.02 } }),
    });
    const inputs: { base: LayoutInput; tolerancePx: number }[] = [
      ...(['16:9', '9:16', '1:1', '4:3'] as const).map((aspect) => ({ base: input(aspect, 1920, 1080), tolerancePx: 1 })),
      // Even long edges at both resolutions (1536 and 2048).
      { base: input('original', 2560, 1440, 0, { ...NO_CROP, left: 0.1, right: 0.1 }), tolerancePx: 1 },
      // Long edge rounded to even at both resolutions: up to 1 px at each, i.e. 4/3 + 1 px apart.
      { base: input('original', 2560, 1440, 0, { ...NO_CROP, top: 0.05, bottom: 0.05 }), tolerancePx: 2.5 },
    ];
    const k = 1440 / 1080;
    for (const { base, tolerancePx } of inputs) {
      const small = computeLayout(styled(base), 1080);
      const large = computeLayout(styled(base), 1440);
      const pairs: [number, number][] = [
        [small.canvas.width, large.canvas.width],
        [small.canvas.height, large.canvas.height],
        [small.contentRect.x, large.contentRect.x],
        [small.contentRect.y, large.contentRect.y],
        [small.contentRect.w, large.contentRect.w],
        [small.contentRect.h, large.contentRect.h],
        [small.cornerRadiusPx, large.cornerRadiusPx],
        [small.shadow.blurPx, large.shadow.blurPx],
        [small.shadow.offsetXPx, large.shadow.offsetXPx],
        [small.shadow.offsetYPx, large.shadow.offsetYPx],
      ];
      for (const [a, b] of pairs) expect(Math.abs(a * k - b)).toBeLessThanOrEqual(tolerancePx);
    }
  });

  it('re-lays out on an aspect change without touching timeline data (Requirement 16.2)', () => {
    const project = createDefaultProject({
      media: { screen: 'media/screen.mp4' },
      sourceFrame: { width: 2560, height: 1440 },
      duration: 30,
      inputLogRef: 'events.jsonl',
    });
    project.zoomSegments = [
      { id: 'z1', start: 1, end: 4, scale: 2, focusMode: 'follow', enter: 0.6, exit: 0.6, easing: 'easeInOut', origin: 'auto' },
    ];
    project.cutRanges = [{ id: 'c1', start: 10, end: 12 }];
    const before = deepClone(project);

    const canvases = ASPECTS.map((aspect) => {
      project.style.aspect = aspect;
      return computeLayout(layoutInputFromProject(project), 1080).canvas;
    });

    expect(canvases).toEqual([
      { width: 1920, height: 1080 },
      { width: 1080, height: 1920 },
      { width: 1080, height: 1080 },
      { width: 1440, height: 1080 },
      { width: 1920, height: 1080 },
    ]);
    project.style.aspect = before.style.aspect;
    expect(deepEqual(project, before)).toBe(true);
  });
});

describe('clampViewport', () => {
  // 16:9 picture in a 16:9 canvas with 10% padding: Content_Rect 1536×864 at (192, 108).
  const padded = computeLayout(input('16:9', 1920, 1080, 0.1), 1080);
  // Tall picture in a landscape canvas: Content_Rect 607.5×1080 at (656.25, 0).
  const tall = computeLayout(input('16:9', 1080, 1920, 0), 1080);

  it('returns the identity viewport at scale 1 in both modes', () => {
    for (const layout of [padded, tall]) {
      for (const mode of MODES) {
        for (const [cx, cy] of [
          [0, 1],
          [0.9, 0.1],
          [0.5, 0.5],
        ] as const) {
          const v = clampViewport({ cx, cy, scale: 1 }, layout, mode);
          expect(v.scale).toBe(1);
          expect(v.cx).toBeCloseTo(IDENTITY_VIEWPORT.cx, 12);
          expect(v.cy).toBeCloseTo(IDENTITY_VIEWPORT.cy, 12);
        }
      }
    }
  });

  it('raises scale below 1 to 1', () => {
    expect(clampViewport({ cx: 0.2, cy: 0.3, scale: 0.5 }, padded, 'content')).toEqual({ cx: 0.5, cy: 0.5, scale: 1 });
  });

  it('keeps the content-mode window inside the source frame at the corners', () => {
    expect(clampViewport({ cx: 0, cy: 0, scale: 2 }, padded, 'content')).toEqual({ cx: 0.25, cy: 0.25, scale: 2 });
    expect(clampViewport({ cx: 1, cy: 1, scale: 2 }, padded, 'content')).toEqual({ cx: 0.75, cy: 0.75, scale: 2 });
    expect(clampViewport({ cx: 0.1, cy: 0.95, scale: 4 }, padded, 'content')).toEqual({ cx: 0.125, cy: 0.875, scale: 4 });
  });

  it('keeps the whole-mode window inside the canvas at the corners', () => {
    // At s = 2 the center's canvas position is limited to [480, 1440] × [270, 810].
    const topLeft = clampViewport({ cx: 0, cy: 0, scale: 2 }, padded, 'whole');
    expect(topLeft.cx).toBeCloseTo(0.1875, 12);
    expect(topLeft.cy).toBeCloseTo(0.1875, 12);
    const t = sceneTransform(topLeft, padded, 'whole');
    expect(t.tx).toBeCloseTo(0, 9);
    expect(t.ty).toBeCloseTo(0, 9);

    const bottomRight = clampViewport({ cx: 1, cy: 1, scale: 2 }, padded, 'whole');
    expect(bottomRight.cx).toBeCloseTo(0.8125, 12);
    expect(bottomRight.cy).toBeCloseTo(0.8125, 12);
  });

  it('lets whole mode reach the picture edge where the background is wide enough', () => {
    // Canvas x range at s = 3 is [320, 1600]; the picture's left edge (656.25 px) is inside it.
    expect(clampViewport({ cx: 0, cy: 0, scale: 3 }, tall, 'whole').cx).toBe(0);
    expect(clampViewport({ cx: 0, cy: 0, scale: 3 }, tall, 'whole').cy).toBeCloseTo(1 / 6, 12);
    // Content mode keeps the window inside the picture instead.
    expect(clampViewport({ cx: 0, cy: 0, scale: 3 }, tall, 'content').cx).toBeCloseTo(1 / 6, 12);
  });

  it('leaves an in-bounds viewport unchanged', () => {
    const v: Viewport = { cx: 0.4, cy: 0.6, scale: 2 };
    for (const mode of MODES) expect(clampViewport(v, padded, mode)).toEqual(v);
  });
});

describe('camera mapping', () => {
  const layout = computeLayout(input('9:16', 2560, 1440, 0.05), 1080);
  const r = layout.contentRect;
  const v: Viewport = { cx: 0.3, cy: 0.7, scale: 2 };

  it('maps the viewport center to the Content_Rect center in content mode', () => {
    expectPointClose(sourceToCanvas({ x: v.cx, y: v.cy }, v, layout, 'content'), { x: r.x + r.w / 2, y: r.y + r.h / 2 });
  });

  it('maps the viewport center to the canvas center in whole mode', () => {
    expectPointClose(sourceToCanvas({ x: v.cx, y: v.cy }, v, layout, 'whole'), {
      x: layout.canvas.width / 2,
      y: layout.canvas.height / 2,
    });
  });

  it('maps the source frame onto Content_Rect at the identity viewport', () => {
    for (const mode of MODES) {
      expectPointClose(sourceToCanvas({ x: 0, y: 0 }, IDENTITY_VIEWPORT, layout, mode), { x: r.x, y: r.y });
      expectPointClose(sourceToCanvas({ x: 1, y: 1 }, IDENTITY_VIEWPORT, layout, mode), { x: r.x + r.w, y: r.y + r.h });
    }
  });

  it('round-trips through canvasToSource', () => {
    for (const mode of MODES) {
      const p = { x: 0.82, y: 0.13 };
      expectPointClose(canvasToSource(sourceToCanvas(p, v, layout, mode), v, layout, mode), p, 12);
    }
  });

  it('agrees with sceneTransform', () => {
    const p = { x: 0.82, y: 0.13 };
    const whole = sceneTransform(v, layout, 'whole');
    const unzoomed = { x: r.x + p.x * r.w, y: r.y + p.y * r.h };
    expectPointClose(
      { x: unzoomed.x * whole.scale + whole.tx, y: unzoomed.y * whole.scale + whole.ty },
      sourceToCanvas(p, v, layout, 'whole'),
    );

    const content = sceneTransform(v, layout, 'content');
    const sourcePx = { x: p.x * layout.sourceSize.width, y: p.y * layout.sourceSize.height };
    expectPointClose(
      { x: sourcePx.x * content.scale + content.tx, y: sourcePx.y * content.scale + content.ty },
      sourceToCanvas(p, v, layout, 'content'),
    );
    expect(sceneTransform(IDENTITY_VIEWPORT, layout, 'whole').scale).toBe(1);
  });

  it('reports the visible source region', () => {
    const content = visibleSourceRect(v, layout, 'content');
    expectPointClose(content, { x: 0.05, y: 0.45 });
    expect(content.w).toBe(0.5);
    expect(content.h).toBe(0.5);

    const whole = visibleSourceRect(v, layout, 'whole');
    expectPointClose(whole, canvasToSource({ x: 0, y: 0 }, v, layout, 'whole'));
    expectPointClose(
      { x: whole.x + whole.w, y: whole.y + whole.h },
      canvasToSource({ x: layout.canvas.width, y: layout.canvas.height }, v, layout, 'whole'),
    );
  });
});

describe('layout properties', () => {
  const unitCropEdge = fc.double({ min: 0, max: 0.45, noNaN: true });
  const layoutArb = fc
    .record({
      aspect: fc.constantFrom(...ASPECTS),
      width: fc.integer({ min: 16, max: 7680 }),
      height: fc.integer({ min: 16, max: 4320 }),
      crop: fc.record({ top: unitCropEdge, bottom: unitCropEdge, left: unitCropEdge, right: unitCropEdge }),
      padding: fc.double({ min: 0, max: 0.25, noNaN: true }),
      tier: fc.constantFrom(...RESOLUTION_TIERS),
    })
    .map(({ aspect, width, height, crop, padding, tier }) => computeLayout(input(aspect, width, height, padding, crop), tier));
  const viewportArb = fc.record({
    cx: fc.double({ min: -1, max: 2, noNaN: true }),
    cy: fc.double({ min: -1, max: 2, noNaN: true }),
    scale: fc.double({ min: 0.25, max: 8, noNaN: true }),
  });
  const modeArb = fc.constantFrom(...MODES);

  it('clamped viewports stay inside the zoomable area', () => {
    assertProperty(
      fc.property(layoutArb, viewportArb, modeArb, (layout, raw, mode) => {
        const v = clampViewport(raw, layout, mode);
        expect(v.scale).toBe(Math.max(1, raw.scale));
        if (mode === 'content') {
          const w = visibleSourceRect(v, layout, mode);
          const eps = 1e-9;
          expect(w.x).toBeGreaterThanOrEqual(-eps);
          expect(w.y).toBeGreaterThanOrEqual(-eps);
          expect(w.x + w.w).toBeLessThanOrEqual(1 + eps);
          expect(w.y + w.h).toBeLessThanOrEqual(1 + eps);
        } else {
          // Visible scene window in unzoomed canvas px: [−t/s, (size − t)/s].
          const t = sceneTransform(v, layout, mode);
          const { width: W, height: H } = layout.canvas;
          const eps = 1e-9 * Math.max(W, H);
          expect(-t.tx / t.scale).toBeGreaterThanOrEqual(-eps);
          expect(-t.ty / t.scale).toBeGreaterThanOrEqual(-eps);
          expect((W - t.tx) / t.scale).toBeLessThanOrEqual(W + eps);
          expect((H - t.ty) / t.scale).toBeLessThanOrEqual(H + eps);
        }
      }),
    );
  });

  it('canvasToSource inverts sourceToCanvas', () => {
    const pointArb = fc.record({
      x: fc.double({ min: -0.5, max: 1.5, noNaN: true }),
      y: fc.double({ min: -0.5, max: 1.5, noNaN: true }),
    });
    const scaledViewportArb = viewportArb.map((v) => ({ ...v, scale: Math.max(1, v.scale) }));
    assertProperty(
      fc.property(layoutArb, scaledViewportArb, modeArb, pointArb, (layout, v, mode, p) => {
        const back = canvasToSource(sourceToCanvas(p, v, layout, mode), v, layout, mode);
        expect(Math.abs(back.x - p.x)).toBeLessThan(1e-9);
        expect(Math.abs(back.y - p.y)).toBeLessThan(1e-9);
      }),
    );
  });
});
