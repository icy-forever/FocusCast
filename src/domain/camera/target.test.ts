import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../../shared/testing/pbt';
import { clampViewport, computeLayout, sourceToCanvas, visibleSourceRect, type Layout, type ZoomMode } from '../layout';
import { deepEqual, type AspectRatio, type ZoomSegment } from '../model';
import { deepFreeze } from '../util/clone';
import {
  CHAIN_GAP_SECONDS,
  MAX_ZOOM_SCALE,
  classifyTime,
  inDeadZone,
  initialTargetState,
  isChainedWithNext,
  isChainedWithPrev,
  portraitFillScale,
  segmentTargetScale,
  stepTarget,
  type CameraRegion,
  type CursorSample,
  type TargetInputs,
  type TargetState,
} from './target';
import { IDENTITY_VIEWPORT, type Viewport } from './types';

function layoutOf(aspect: AspectRatio, width: number, height: number, padding = 0, shortEdge = 1080): Layout {
  return computeLayout(
    {
      aspect,
      sourceFrame: { width, height },
      crop: { top: 0, bottom: 0, left: 0, right: 0 },
      frame: { padding, cornerRadius: 0, shadow: { blur: 0, opacity: 0, offsetX: 0, offsetY: 0 } },
    },
    shortEdge,
  );
}

function seg(id: string, start: number, end: number, overrides: Partial<ZoomSegment> = {}): ZoomSegment {
  return {
    id,
    start,
    end,
    scale: 2,
    focusMode: 'follow',
    enter: 0.6,
    exit: 0.6,
    easing: 'easeInOut',
    origin: 'auto',
    ...overrides,
  };
}

/** 16:9 source in a 16:9 Canvas without padding: Content_Rect is the Canvas. */
const FLAT = layoutOf('16:9', 1920, 1080);
/** 16:9 source in a 16:9 Canvas with 8% padding: background shows around the picture. */
const PADDED = layoutOf('16:9', 1920, 1080, 0.08);
/** 16:9 source in a 9:16 Canvas: Content_Rect is 1080×607.5 in a 1080×1920 Canvas. */
const PORTRAIT = layoutOf('9:16', 1920, 1080);
const PORTRAIT_FILL = 1920 / 607.5;

function cursorAt(x: number, y: number, outside = false): CursorSample {
  return { x, y, outside };
}

function inSegment(segment: ZoomSegment, index = 0): CameraRegion {
  return { kind: 'segment', segment, index };
}

const IDLE: CameraRegion = { kind: 'idle' };

function inputs(overrides: Partial<TargetInputs>): TargetInputs {
  return {
    t: 0,
    region: IDLE,
    cursor: cursorAt(0.5, 0.5),
    currentViewport: { cx: 0.5, cy: 0.5, scale: 1 },
    follow: { deadZone: 0.5 },
    layout: FLAT,
    zoomMode: 'content',
    portraitFillScale: 1,
    ...overrides,
  };
}

function state(cx: number, cy: number, regionKey: string | null): TargetState {
  return { cx, cy, regionKey };
}

function expectViewportClose(actual: Viewport, expected: Viewport, digits = 9): void {
  expect(actual.cx).toBeCloseTo(expected.cx, digits);
  expect(actual.cy).toBeCloseTo(expected.cy, digits);
  expect(actual.scale).toBeCloseTo(expected.scale, digits);
}

describe('classifyTime', () => {
  const a = seg('a', 1, 2);
  const b = seg('b', 3, 4); // 1.0 s after a: chained
  const c = seg('c', 5.01, 6); // 1.01 s after b: not chained
  const segments = [a, b, c];

  it('is idle with no segments, before the first and from the end of the last', () => {
    expect(classifyTime(1, [])).toEqual({ kind: 'idle' });
    expect(classifyTime(0.999, segments)).toEqual({ kind: 'idle' });
    expect(classifyTime(6, segments)).toEqual({ kind: 'idle' });
    expect(classifyTime(100, segments)).toEqual({ kind: 'idle' });
    expect(classifyTime(Number.NaN, segments)).toEqual({ kind: 'idle' });
  });

  it('treats segments as half-open [start, end)', () => {
    expect(classifyTime(1, segments)).toEqual({ kind: 'segment', segment: a, index: 0 });
    expect(classifyTime(1.999, segments)).toEqual({ kind: 'segment', segment: a, index: 0 });
    expect(classifyTime(5.5, segments)).toEqual({ kind: 'segment', segment: c, index: 2 });
  });

  it('chains a gap of exactly 1.0 s but not one of 1.01 s', () => {
    const gap = { kind: 'chainGap', prev: a, next: b, prevIndex: 0 };
    expect(classifyTime(2, segments)).toEqual(gap);
    expect(classifyTime(2.5, segments)).toEqual(gap);
    expect(classifyTime(2.999, segments)).toEqual(gap);
    expect(classifyTime(3, segments)).toEqual({ kind: 'segment', segment: b, index: 1 });
    expect(classifyTime(4, segments)).toEqual({ kind: 'idle' });
    expect(classifyTime(5, segments)).toEqual({ kind: 'idle' });
  });

  it('chains a 1.0 s gap whose float difference is slightly above 1', () => {
    expect(4.4 - 3.4).toBeGreaterThan(1);
    const p = seg('p', 2, 3.4);
    const q = seg('q', 4.4, 5);
    expect(classifyTime(4, [p, q])).toEqual({ kind: 'chainGap', prev: p, next: q, prevIndex: 0 });
    expect(isChainedWithNext([p, q], 0)).toBe(true);
  });

  it('gives the shared boundary of touching segments to the later one', () => {
    const p = seg('p', 1, 2);
    const q = seg('q', 2, 3);
    expect(classifyTime(2, [p, q])).toEqual({ kind: 'segment', segment: q, index: 1 });
    expect(classifyTime(1.999, [p, q])).toEqual({ kind: 'segment', segment: p, index: 0 });
  });

  it('agrees with a linear scan for any sorted, non-overlapping segments', () => {
    function classifyLinear(t: number, segs: readonly ZoomSegment[]): CameraRegion {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i]!;
        if (s.start <= t && t < s.end) return { kind: 'segment', segment: s, index: i };
      }
      for (let i = 0; i + 1 < segs.length; i++) {
        const p = segs[i]!;
        const n = segs[i + 1]!;
        if (p.end <= t && t < n.start && n.start - p.end <= CHAIN_GAP_SECONDS + 1e-9) {
          return { kind: 'chainGap', prev: p, next: n, prevIndex: i };
        }
      }
      return { kind: 'idle' };
    }
    const part = fc.record({
      gap: fc.oneof(fc.constantFrom(0, 0.999, 1, 1.01), fc.double({ min: 0, max: 3, noNaN: true })),
      len: fc.double({ min: 0.5, max: 4, noNaN: true }),
    });
    const segmentsArb = fc.array(part, { maxLength: 8 }).map((parts) => {
      let lastEnd = 0;
      return parts.map((p, i) => {
        const start = lastEnd + p.gap;
        lastEnd = start + p.len;
        return seg(`s${i}`, start, lastEnd);
      });
    });
    assertProperty(
      fc.property(segmentsArb, fc.double({ min: -1, max: 60, noNaN: true }), (segs, t) => {
        const times = [t, ...segs.flatMap((s) => [s.start, s.end])];
        for (const time of times) {
          expect(classifyTime(time, segs)).toEqual(classifyLinear(time, segs));
        }
      }),
    );
  });
});

describe('isChainedWithPrev / isChainedWithNext', () => {
  const segments = [seg('a', 0, 1), seg('b', 1, 2), seg('c', 3, 4), seg('d', 5.01, 6)];

  it('chains touching segments and gaps up to 1.0 s', () => {
    expect(isChainedWithNext(segments, 0)).toBe(true); // touching
    expect(isChainedWithPrev(segments, 1)).toBe(true);
    expect(isChainedWithNext(segments, 1)).toBe(true); // gap 1.0
    expect(isChainedWithPrev(segments, 2)).toBe(true);
    expect(isChainedWithNext(segments, 2)).toBe(false); // gap 1.01
    expect(isChainedWithPrev(segments, 3)).toBe(false);
  });

  it('is false at the ends and out of range', () => {
    expect(isChainedWithPrev(segments, 0)).toBe(false);
    expect(isChainedWithNext(segments, 3)).toBe(false);
    expect(isChainedWithPrev(segments, 7)).toBe(false);
    expect(isChainedWithNext(segments, -1)).toBe(false);
    expect(isChainedWithNext([], 0)).toBe(false);
  });
});

describe('inDeadZone', () => {
  it('is the central deadZone fraction of the visible source rect', () => {
    // Content mode at scale 2: visible width 0.5, so a 50% dead zone reaches 0.125 from the center.
    const v = { cx: 0.5, cy: 0.5, scale: 2 };
    expect(inDeadZone({ x: 0.62, y: 0.5 }, v, 0.5, FLAT, 'content')).toBe(true);
    expect(inDeadZone({ x: 0.63, y: 0.5 }, v, 0.5, FLAT, 'content')).toBe(false);
    expect(inDeadZone({ x: 0.5, y: 0.38 }, v, 0.5, FLAT, 'content')).toBe(true);
    expect(inDeadZone({ x: 0.5, y: 0.37 }, v, 0.5, FLAT, 'content')).toBe(false);
  });

  it('measures the whole Canvas in whole mode', () => {
    // PADDED: Content_Rect is 1612.8 px of the 1920 px Canvas, so the visible rect at identity is
    // 1920 / 1612.8 ≈ 1.19 source widths and a 50% dead zone reaches ≈ 0.298 from the center.
    expect(inDeadZone({ x: 0.79, y: 0.5 }, IDENTITY_VIEWPORT, 0.5, PADDED, 'whole')).toBe(true);
    expect(inDeadZone({ x: 0.79, y: 0.5 }, IDENTITY_VIEWPORT, 0.5, PADDED, 'content')).toBe(false);
  });

  it('never contains the cursor at deadZone 0', () => {
    expect(inDeadZone({ x: 0.5, y: 0.5 }, IDENTITY_VIEWPORT, 0, FLAT, 'content')).toBe(false);
  });
});

describe('stepTarget', () => {
  const zoom = seg('z', 1, 5); // follow, scale 2
  const zoomed: Viewport = { cx: 0.5, cy: 0.5, scale: 2 }; // converged camera inside `zoom`

  describe('idle', () => {
    it('targets scale 1 at the frame center wherever the cursor is', () => {
      for (const layout of [FLAT, PADDED]) {
        for (const zoomMode of ['whole', 'content'] as const) {
          const step = stepTarget(
            state(0.2, 0.8, 'z'),
            inputs({ layout, zoomMode, cursor: cursorAt(0.95, 0.05), currentViewport: { cx: 0.3, cy: 0.3, scale: 1.5 } }),
          );
          expect(step.target).toEqual({ cx: 0.5, cy: 0.5, scale: 1 });
          expect(step.state).toEqual({ cx: 0.5, cy: 0.5, regionKey: null });
        }
      }
    });

    it('ignores the portrait fill scale in content mode', () => {
      const step = stepTarget(initialTargetState(), inputs({ portraitFillScale: 3, cursor: cursorAt(0.9, 0.5) }));
      expect(step.target).toEqual({ cx: 0.5, cy: 0.5, scale: 1 });
    });
  });

  describe('entering a segment', () => {
    it("aims a 'follow' segment at the cursor", () => {
      const step = stepTarget(initialTargetState(), inputs({ region: inSegment(zoom), cursor: cursorAt(0.3, 0.4) }));
      expect(step.state).toEqual({ cx: 0.3, cy: 0.4, regionKey: 'z' });
      expect(step.target).toEqual({ cx: 0.3, cy: 0.4, scale: 2 });
    });

    it('ignores the dead zone on the entry step', () => {
      // The cursor is inside the dead zone of the current viewport, yet the entry aims at it.
      const step = stepTarget(
        state(0.3, 0.3, null),
        inputs({ region: inSegment(zoom), cursor: cursorAt(0.52, 0.48), currentViewport: zoomed }),
      );
      expect(step.target).toEqual({ cx: 0.52, cy: 0.48, scale: 2 });
    });

    it("aims a 'fixed' segment at its focus", () => {
      const fixed = seg('f', 1, 5, { focusMode: 'fixed', focus: { x: 0.6, y: 0.65 }, scale: 2.5 });
      const step = stepTarget(initialTargetState(), inputs({ region: inSegment(fixed), cursor: cursorAt(0.1, 0.1) }));
      expect(step.state).toEqual({ cx: 0.6, cy: 0.65, regionKey: 'f' });
      expect(step.target).toEqual({ cx: 0.6, cy: 0.65, scale: 2.5 });
    });

    it('keeps the previous aim when the cursor is outside the recording area', () => {
      const step = stepTarget(initialTargetState(), inputs({ region: inSegment(zoom), cursor: cursorAt(1.2, 0.1, true) }));
      expect(step.state).toEqual({ cx: 0.5, cy: 0.5, regionKey: 'z' });
      expect(step.target).toEqual({ cx: 0.5, cy: 0.5, scale: 2 });
    });
  });

  describe("inside a 'follow' segment", () => {
    const entered = state(0.5, 0.5, 'z');

    it('holds the target while the cursor wiggles inside the dead zone', () => {
      // Visible width 0.5 at scale 2; the 50% dead zone reaches 0.125 from the viewport center.
      let s = entered;
      for (const [x, y] of [
        [0.55, 0.45],
        [0.6, 0.4],
        [0.4, 0.6],
        [0.62, 0.38],
      ] as const) {
        const step = stepTarget(s, inputs({ region: inSegment(zoom), cursor: cursorAt(x, y), currentViewport: zoomed }));
        expect(step.target).toEqual({ cx: 0.5, cy: 0.5, scale: 2 });
        s = step.state;
      }
      expect(s).toEqual(entered);
    });

    it('re-aims at the cursor once it leaves the dead zone on either axis', () => {
      const right = stepTarget(entered, inputs({ region: inSegment(zoom), cursor: cursorAt(0.7, 0.52), currentViewport: zoomed }));
      expect(right.target).toEqual({ cx: 0.7, cy: 0.52, scale: 2 });
      expect(right.state).toEqual({ cx: 0.7, cy: 0.52, regionKey: 'z' });

      const down = stepTarget(entered, inputs({ region: inSegment(zoom), cursor: cursorAt(0.5, 0.7), currentViewport: zoomed }));
      expect(down.target).toEqual({ cx: 0.5, cy: 0.7, scale: 2 });
    });

    it('measures the dead zone around the actual viewport, not the held aim', () => {
      // Aim held at 0.7, camera still at 0.5: the cursor at 0.55 is inside the camera's dead zone.
      const step = stepTarget(
        state(0.7, 0.5, 'z'),
        inputs({ region: inSegment(zoom), cursor: cursorAt(0.55, 0.5), currentViewport: zoomed }),
      );
      expect(step.target.cx).toBe(0.7);
    });

    it('follows the cursor exactly at deadZone 0', () => {
      const held = state(0.3, 0.3, 'z');
      const at = (deadZone: number) =>
        stepTarget(held, inputs({ region: inSegment(zoom), follow: { deadZone }, cursor: cursorAt(0.5, 0.5), currentViewport: zoomed }));
      expect(at(0).target).toEqual({ cx: 0.5, cy: 0.5, scale: 2 });
      expect(at(0.5).target).toEqual({ cx: 0.3, cy: 0.3, scale: 2 });

      const tiny = stepTarget(
        held,
        inputs({ region: inSegment(zoom), follow: { deadZone: 0 }, cursor: cursorAt(0.501, 0.5), currentViewport: zoomed }),
      );
      expect(tiny.target).toEqual({ cx: 0.501, cy: 0.5, scale: 2 });
    });

    it('only re-aims near the edges at deadZone 0.9', () => {
      // 90% of the 0.5 visible width reaches 0.225 from the center.
      const at = (x: number) =>
        stepTarget(entered, inputs({ region: inSegment(zoom), follow: { deadZone: 0.9 }, cursor: cursorAt(x, 0.5), currentViewport: zoomed }));
      expect(at(0.7).target).toEqual({ cx: 0.5, cy: 0.5, scale: 2 });
      expect(at(0.74).target).toEqual({ cx: 0.74, cy: 0.5, scale: 2 });
    });

    it('holds the target while the cursor is outside the recording area or unknown', () => {
      for (const cursor of [cursorAt(0.95, 0.95, true), cursorAt(Number.NaN, 0.5)]) {
        const step = stepTarget(entered, inputs({ region: inSegment(zoom), cursor, currentViewport: zoomed }));
        expect(step.target).toEqual({ cx: 0.5, cy: 0.5, scale: 2 });
        expect(step.state).toEqual(entered);
      }
    });
  });

  describe("inside a 'fixed' segment", () => {
    it('targets the focus at every step and ignores the cursor', () => {
      const fixed = seg('f', 1, 5, { focusMode: 'fixed', focus: { x: 0.3, y: 0.7 } });
      let s = initialTargetState();
      for (const [x, y] of [
        [0.9, 0.1],
        [0.05, 0.95],
        [0.5, 0.5],
      ] as const) {
        const step = stepTarget(s, inputs({ region: inSegment(fixed), cursor: cursorAt(x, y), currentViewport: { cx: 0.6, cy: 0.4, scale: 2 } }));
        expect(step.target).toEqual({ cx: 0.3, cy: 0.7, scale: 2 });
        s = step.state;
      }
    });
  });

  describe('clamping', () => {
    it('clamps the target in content mode but keeps the raw aim in the state', () => {
      const step = stepTarget(initialTargetState(), inputs({ region: inSegment(zoom), cursor: cursorAt(0.02, 0.98) }));
      expect(step.target).toEqual({ cx: 0.25, cy: 0.75, scale: 2 });
      expect(step.state).toEqual({ cx: 0.02, cy: 0.98, regionKey: 'z' });
    });

    it('keeps the visible scene window inside the Canvas in whole mode', () => {
      const step = stepTarget(
        initialTargetState(),
        inputs({ region: inSegment(zoom), cursor: cursorAt(0, 1), layout: PADDED, zoomMode: 'whole' }),
      );
      expect(step.target).not.toEqual({ cx: 0, cy: 1, scale: 2 });
      // Map the visible source rect into the unzoomed scene; it must lie inside the Canvas.
      const rect = visibleSourceRect(step.target, PADDED, 'whole');
      const topLeft = sourceToCanvas({ x: rect.x, y: rect.y }, IDENTITY_VIEWPORT, PADDED, 'whole');
      const bottomRight = sourceToCanvas({ x: rect.x + rect.w, y: rect.y + rect.h }, IDENTITY_VIEWPORT, PADDED, 'whole');
      expect(topLeft.x).toBeCloseTo(0, 6); // pushed against the left edge
      expect(bottomRight.y).toBeCloseTo(PADDED.canvas.height, 6); // and the bottom edge
      expect(topLeft.y).toBeGreaterThanOrEqual(-1e-6);
      expect(bottomRight.x).toBeLessThanOrEqual(PADDED.canvas.width + 1e-6);
    });
  });

  describe('chain gap', () => {
    const a = seg('a', 1, 2);
    const next = seg('b', 2.5, 4, { scale: 3 });
    const gap: CameraRegion = { kind: 'chainGap', prev: a, next, prevIndex: 0 };
    const inA = state(0.3, 0.3, 'a');

    it("reports the next segment's entry target without entering it", () => {
      const step = stepTarget(inA, inputs({ region: gap, cursor: cursorAt(0.6, 0.55), currentViewport: { cx: 0.3, cy: 0.3, scale: 2 } }));
      expect(step.target).toEqual({ cx: 0.6, cy: 0.55, scale: 3 });
      expect(step.state).toEqual({ cx: 0.6, cy: 0.55, regionKey: null });

      // At next.start the entry rule still fires: it aims at the cursor even inside the dead zone.
      const entry = stepTarget(
        step.state,
        inputs({ region: inSegment(next, 1), cursor: cursorAt(0.62, 0.56), currentViewport: { cx: 0.6, cy: 0.55, scale: 3 } }),
      );
      expect(entry.target).toEqual({ cx: 0.62, cy: 0.56, scale: 3 });
      expect(entry.state.regionKey).toBe('b');
    });

    it("reports a fixed next segment's focus", () => {
      const fixedNext = seg('b', 2.5, 4, { scale: 3, focusMode: 'fixed', focus: { x: 0.7, y: 0.3 } });
      const step = stepTarget(
        inA,
        inputs({ region: { kind: 'chainGap', prev: a, next: fixedNext, prevIndex: 0 }, cursor: cursorAt(0.1, 0.9) }),
      );
      expect(step.target).toEqual({ cx: 0.7, cy: 0.3, scale: 3 });
      expect(step.state.regionKey).toBeNull();
    });
  });

  describe('portrait fill', () => {
    const base = { layout: PORTRAIT, zoomMode: 'whole' as const, portraitFillScale: PORTRAIT_FILL };
    const idleView = clampViewport({ cx: 0.5, cy: 0.5, scale: PORTRAIT_FILL }, PORTRAIT, 'whole');

    it('follows the cursor horizontally only while idle', () => {
      const first = stepTarget(initialTargetState(), inputs({ ...base, cursor: cursorAt(0.9, 0.2), currentViewport: idleView }));
      expect(first.state).toEqual({ cx: 0.9, cy: 0.5, regionKey: null });
      expectViewportClose(first.target, clampViewport({ cx: 0.9, cy: 0.5, scale: PORTRAIT_FILL }, PORTRAIT, 'whole'));
      expect(first.target.cy).toBe(0.5);
      expect(first.target.cx).toBeGreaterThan(0.8);

      // Camera converged on the target; a vertical move inside the horizontal dead zone changes nothing.
      const second = stepTarget(first.state, inputs({ ...base, cursor: cursorAt(0.88, 0.8), currentViewport: first.target }));
      expect(second.target).toEqual(first.target);

      // Leaving the dead zone horizontally re-aims cx; cy stays at the center.
      const third = stepTarget(second.state, inputs({ ...base, cursor: cursorAt(0.5, 0.8), currentViewport: first.target }));
      expectViewportClose(third.target, { cx: 0.5, cy: 0.5, scale: PORTRAIT_FILL });
    });

    it('holds the center while the cursor stays inside the dead zone', () => {
      const step = stepTarget(initialTargetState(), inputs({ ...base, cursor: cursorAt(0.55, 0.9), currentViewport: idleView }));
      expectViewportClose(step.target, { cx: 0.5, cy: 0.5, scale: PORTRAIT_FILL });
    });

    it('starts idle following from the camera position after a segment', () => {
      const camera = { cx: 0.6, cy: 0.5, scale: PORTRAIT_FILL };
      const step = stepTarget(state(0.2, 0.3, 'z'), inputs({ ...base, cursor: cursorAt(0.62, 0.9), currentViewport: camera }));
      expect(step.state).toEqual({ cx: 0.6, cy: 0.5, regionKey: null });
    });

    it('multiplies segment scales by the fill scale, capped at 5', () => {
      const step = stepTarget(initialTargetState(), inputs({ ...base, region: inSegment(seg('z', 1, 5, { scale: 1.5 })), cursor: cursorAt(0.5, 0.5) }));
      expect(step.target.scale).toBeCloseTo(1.5 * PORTRAIT_FILL, 9);
      const capped = stepTarget(initialTargetState(), inputs({ ...base, region: inSegment(zoom), cursor: cursorAt(0.5, 0.5) }));
      expect(capped.target.scale).toBe(MAX_ZOOM_SCALE);
    });
  });
});

describe('portraitFillScale', () => {
  it('fills the Canvas height for a 16:9 source in a 9:16 Canvas', () => {
    const s = portraitFillScale(PORTRAIT, true, 'whole');
    expect(s).toBeCloseTo(PORTRAIT_FILL, 9);
    // The visible window is exactly the source height and has the Canvas aspect ratio (Req 16.3).
    const view = visibleSourceRect({ cx: 0.5, cy: 0.5, scale: s }, PORTRAIT, 'whole');
    expect(view.h).toBeCloseTo(1, 9);
    const r = PORTRAIT.contentRect;
    expect((view.w * r.w) / (view.h * r.h)).toBeCloseTo(PORTRAIT.canvas.width / PORTRAIT.canvas.height, 9);
  });

  it('includes the padding in the fill scale', () => {
    const padded = layoutOf('1:1', 1920, 1080, 0.1);
    expect(portraitFillScale(padded, true, 'whole')).toBeCloseTo(padded.canvas.height / padded.contentRect.h, 9);
    expect(portraitFillScale(padded, true, 'whole')).toBeGreaterThan(1080 / 607.5);
  });

  it('is 1 when disabled, in content mode, or when the source is not wider than the Canvas', () => {
    expect(portraitFillScale(PORTRAIT, false, 'whole')).toBe(1);
    expect(portraitFillScale(PORTRAIT, true, 'content')).toBe(1);
    expect(portraitFillScale(FLAT, true, 'whole')).toBe(1);
    expect(portraitFillScale(PADDED, true, 'whole')).toBe(1);
    expect(portraitFillScale(layoutOf('16:9', 1080, 1920), true, 'whole')).toBe(1);
    // 'original' rounds the long edge to an even pixel count: 1366×768 → 1920×1080, 0.05% narrower.
    expect(portraitFillScale(layoutOf('original', 1366, 768), true, 'whole')).toBe(1);
  });
});

describe('segmentTargetScale', () => {
  it('multiplies by the base scale and caps at max(base, 5)', () => {
    expect(segmentTargetScale({ scale: 2 }, 1)).toBe(2);
    expect(segmentTargetScale({ scale: 5 }, 1)).toBe(5);
    expect(segmentTargetScale({ scale: 1.5 }, 3)).toBe(4.5);
    expect(segmentTargetScale({ scale: 2 }, 3)).toBe(5);
    expect(segmentTargetScale({ scale: 2 }, 6)).toBe(6);
  });
});

describe('stepTarget properties', () => {
  const ASPECTS: readonly AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', 'original'];
  const MODES: readonly ZoomMode[] = ['whole', 'content'];
  const unitish = fc.double({ min: -0.5, max: 1.5, noNaN: true });
  const unit = fc.double({ min: 0, max: 1, noNaN: true });
  const segmentArb = (id: string, start: number, end: number) =>
    fc
      .record({ scale: fc.double({ min: 1.1, max: 5, noNaN: true }), fixed: fc.boolean(), x: unit, y: unit })
      .map(({ scale, fixed, x, y }) =>
        seg(id, start, end, fixed ? { scale, focusMode: 'fixed', focus: { x, y } } : { scale, focus: { x, y } }),
      );
  const regionArb: fc.Arbitrary<CameraRegion> = fc.oneof(
    fc.constant<CameraRegion>({ kind: 'idle' }),
    segmentArb('a', 1, 3).map((segment): CameraRegion => ({ kind: 'segment', segment, index: 0 })),
    fc
      .tuple(segmentArb('a', 1, 3), segmentArb('b', 3.5, 5))
      .map(([prev, next]): CameraRegion => ({ kind: 'chainGap', prev, next, prevIndex: 0 })),
  );
  const caseArb = fc.record({
    aspect: fc.constantFrom(...ASPECTS),
    width: fc.integer({ min: 320, max: 3840 }),
    height: fc.integer({ min: 240, max: 2160 }),
    padding: fc.double({ min: 0, max: 0.25, noNaN: true }),
    shortEdge: fc.constantFrom(360, 720, 1080),
    mode: fc.constantFrom(...MODES),
    portraitFill: fc.boolean(),
    region: regionArb,
    prev: fc.record({ cx: unitish, cy: unitish, regionKey: fc.constantFrom(null, 'a', 'b') }),
    cursor: fc.record({ x: unitish, y: unitish, outside: fc.boolean() }),
    viewport: fc.record({ cx: unitish, cy: unitish, scale: fc.double({ min: 1, max: 8, noNaN: true }) }),
    deadZone: fc.double({ min: 0, max: 0.9, noNaN: true }),
  });

  it('returns a clamped target (clampViewport leaves it unchanged) with scale ≥ 1, purely', () => {
    assertProperty(
      fc.property(caseArb, (c) => {
        const layout = layoutOf(c.aspect, c.width, c.height, c.padding, c.shortEdge);
        const inp = deepFreeze<TargetInputs>({
          t: 2,
          region: c.region,
          cursor: c.cursor,
          currentViewport: clampViewport(c.viewport, layout, c.mode),
          follow: { deadZone: c.deadZone },
          layout,
          zoomMode: c.mode,
          portraitFillScale: portraitFillScale(layout, c.portraitFill, c.mode),
        });
        const prev = deepFreeze(c.prev);
        const step = stepTarget(prev, inp);
        const { target } = step;
        expect(Number.isFinite(target.cx) && Number.isFinite(target.cy)).toBe(true);
        expect(target.scale).toBeGreaterThanOrEqual(1);
        expect(clampViewport(target, layout, c.mode)).toEqual(target);
        expect(deepEqual(stepTarget(prev, inp), step)).toBe(true);
      }),
    );
  });
});
