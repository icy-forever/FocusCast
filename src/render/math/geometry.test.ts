import { describe, expect, it } from 'vitest';
import { IDENTITY_VIEWPORT } from '../../domain/camera/types';
import { clampViewport, computeLayout, sourceToCanvas, type LayoutInput, type ZoomMode } from '../../domain/layout';
import { DEFAULT_STYLE, type AspectRatio } from '../../domain/model';
import { fc } from '../../shared/testing/pbt';
import { computeFrameGeometry, outputPxPerTexel, outputToTextureUv } from './geometry';

const NO_CROP = { top: 0, bottom: 0, left: 0, right: 0 };

function layoutFor(aspect: AspectRatio, crop = NO_CROP, sourceFrame = { width: 2560, height: 1440 }, shortEdge = 1080) {
  const input: LayoutInput = { aspect, sourceFrame, crop, frame: { ...DEFAULT_STYLE.frame, shadow: { ...DEFAULT_STYLE.frame.shadow } } };
  return computeLayout(input, shortEdge);
}

const apply = (m: { sx: number; sy: number; ox: number; oy: number }, x: number, y: number) => ({
  x: x * m.sx + m.ox,
  y: y * m.sy + m.oy,
});

const modes: ZoomMode[] = ['whole', 'content'];

describe('computeFrameGeometry', () => {
  it.each(modes)('%s mode at the identity viewport: clip = Content_Rect, corners map to (0,0) and (1,1)', (mode) => {
    const layout = layoutFor('16:9');
    const g = computeFrameGeometry(layout, IDENTITY_VIEWPORT, mode);
    const r = layout.contentRect;
    expect(g.contentClip.x).toBeCloseTo(r.x, 9);
    expect(g.contentClip.y).toBeCloseTo(r.y, 9);
    expect(g.contentClip.w).toBeCloseTo(r.w, 9);
    expect(g.contentClip.h).toBeCloseTo(r.h, 9);
    expect(g.contentRadius).toBeCloseTo(layout.cornerRadiusPx, 9);
    const tl = apply(g.outputToSource, r.x, r.y);
    const br = apply(g.outputToSource, r.x + r.w, r.y + r.h);
    expect(tl.x).toBeCloseTo(0, 9);
    expect(tl.y).toBeCloseTo(0, 9);
    expect(br.x).toBeCloseTo(1, 9);
    expect(br.y).toBeCloseTo(1, 9);
    expect(g.backdrop).toEqual({ scale: 1, tx: 0, ty: 0 });
  });

  it('whole mode scales the clip and its corner radius with the zoom; content mode keeps them', () => {
    const layout = layoutFor('16:9');
    const v = clampViewport({ cx: 0.2, cy: 0.8, scale: 3 }, layout, 'whole');
    const whole = computeFrameGeometry(layout, v, 'whole');
    expect(whole.contentClip.w).toBeCloseTo(layout.contentRect.w * 3, 9);
    expect(whole.contentRadius).toBeCloseTo(layout.cornerRadiusPx * 3, 9);
    expect(whole.backdrop.scale).toBe(3);

    const content = computeFrameGeometry(layout, clampViewport(v, layout, 'content'), 'content');
    expect(content.contentClip).toEqual(layout.contentRect);
    expect(content.contentRadius).toBe(layout.cornerRadiusPx);
    expect(content.backdrop).toEqual({ scale: 1, tx: 0, ty: 0 });
  });

  it('agrees with the domain sourceToCanvas mapping and inverts exactly', () => {
    const aspects: AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', 'original'];
    fc.assert(
      fc.property(
        fc.constantFrom(...aspects),
        fc.constantFrom(...modes),
        fc.record({
          scale: fc.double({ min: 1, max: 5, noNaN: true }),
          cx: fc.double({ min: 0, max: 1, noNaN: true }),
          cy: fc.double({ min: 0, max: 1, noNaN: true }),
        }),
        fc.record({ x: fc.double({ min: 0, max: 1, noNaN: true }), y: fc.double({ min: 0, max: 1, noNaN: true }) }),
        (aspect, mode, raw, p) => {
          const layout = layoutFor(aspect);
          const v = clampViewport(raw, layout, mode);
          const g = computeFrameGeometry(layout, v, mode);
          const expected = sourceToCanvas(p, v, layout, mode);
          const out = apply(g.sourceToOutput, p.x, p.y);
          const back = apply(g.outputToSource, out.x, out.y);
          return (
            Math.abs(out.x - expected.x) < 1e-6 &&
            Math.abs(out.y - expected.y) < 1e-6 &&
            Math.abs(back.x - p.x) < 1e-9 &&
            Math.abs(back.y - p.y) < 1e-9
          );
        },
      ),
    );
  });

  it('whole-mode clip is where the domain maps the Source_Frame corners', () => {
    const layout = layoutFor('9:16');
    const v = clampViewport({ cx: 0.9, cy: 0.1, scale: 2.5 }, layout, 'whole');
    const g = computeFrameGeometry(layout, v, 'whole');
    const tl = sourceToCanvas({ x: 0, y: 0 }, v, layout, 'whole');
    const br = sourceToCanvas({ x: 1, y: 1 }, v, layout, 'whole');
    expect(g.contentClip.x).toBeCloseTo(tl.x, 6);
    expect(g.contentClip.y).toBeCloseTo(tl.y, 6);
    expect(g.contentClip.x + g.contentClip.w).toBeCloseTo(br.x, 6);
    expect(g.contentClip.y + g.contentClip.h).toBeCloseTo(br.y, 6);
  });
});

describe('outputToTextureUv', () => {
  it.each(modes)('%s mode maps the Content_Rect corners onto the crop rect', (mode) => {
    const crop = { top: 0.1, bottom: 0.05, left: 0.2, right: 0.1 };
    const layout = layoutFor('16:9', crop);
    const g = computeFrameGeometry(layout, IDENTITY_VIEWPORT, mode);
    const m = outputToTextureUv(g, crop);
    const r = layout.contentRect;
    const tl = apply(m, r.x, r.y);
    const br = apply(m, r.x + r.w, r.y + r.h);
    expect(tl.x).toBeCloseTo(0.2, 9);
    expect(tl.y).toBeCloseTo(0.1, 9);
    expect(br.x).toBeCloseTo(0.9, 9);
    expect(br.y).toBeCloseTo(0.95, 9);
  });

  it('samples texel centers exactly when Content_Rect is pixel-aligned at 1:1', () => {
    // 'original' aspect, no padding: the 1920×1080 source fills the 1920×1080 canvas.
    const input: LayoutInput = {
      aspect: 'original',
      sourceFrame: { width: 1920, height: 1080 },
      crop: NO_CROP,
      frame: { padding: 0, cornerRadius: 0, shadow: { blur: 0, opacity: 0, offsetX: 0, offsetY: 0 } },
    };
    const layout = computeLayout(input, 1080);
    const m = outputToTextureUv(computeFrameGeometry(layout, IDENTITY_VIEWPORT, 'whole'), NO_CROP);
    const p = apply(m, 100.5, 200.5);
    expect(p.x * 1920).toBeCloseTo(100.5, 9);
    expect(p.y * 1080).toBeCloseTo(200.5, 9);
  });
});

describe('outputPxPerTexel', () => {
  it('is Content_Rect width × zoom / cropped texture width', () => {
    const layout = layoutFor('16:9');
    const texture = { width: 2560, height: 1440 };
    const at1 = outputPxPerTexel(computeFrameGeometry(layout, IDENTITY_VIEWPORT, 'whole'), NO_CROP, texture);
    expect(at1).toBeCloseTo(layout.contentRect.w / 2560, 9);
    const v = clampViewport({ cx: 0.5, cy: 0.5, scale: 3 }, layout, 'content');
    const at3 = outputPxPerTexel(computeFrameGeometry(layout, v, 'content'), NO_CROP, texture);
    expect(at3).toBeCloseTo((layout.contentRect.w * 3) / 2560, 9);
  });

  it('accounts for the crop and for proxy textures smaller than the source', () => {
    const crop = { top: 0, bottom: 0, left: 0.25, right: 0.25 };
    const layout = layoutFor('16:9', crop);
    const g = computeFrameGeometry(layout, IDENTITY_VIEWPORT, 'whole');
    expect(outputPxPerTexel(g, crop, { width: 1280, height: 720 })).toBeCloseTo(
      Math.min(layout.contentRect.w / 640, layout.contentRect.h / 720),
      9,
    );
  });
});
