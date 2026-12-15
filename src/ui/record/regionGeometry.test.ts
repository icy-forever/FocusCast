import { describe, expect, it } from 'vitest';
import type { Rect } from '../../domain/coords';
import { ASPECT_LOCKS, type AspectLock } from '../../shared/capture';
import {
  aspectRatio,
  clampRect,
  createFromDrag,
  moveRect,
  nudgeRect,
  placeSizeChip,
  placeToolbar,
  refitAspect,
  resizeRect,
  RESIZE_HANDLES,
  snapToPixelGrid,
  type Constraints,
} from './regionGeometry';

const W = 1920;
const H = 1080;
const c: Constraints = { bounds: { width: W, height: H }, minSize: 40, snap: 8 };

function expectRect(actual: Rect, expected: Rect): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
  expect(actual.height).toBeCloseTo(expected.height, 6);
}

function expectInside(rect: Rect): void {
  expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
  expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
  expect(rect.x + rect.width).toBeLessThanOrEqual(W + 1e-9);
  expect(rect.y + rect.height).toBeLessThanOrEqual(H + 1e-9);
}

function expectRatio(rect: Rect, lock: AspectLock): void {
  const ratio = aspectRatio(lock);
  if (ratio !== null) expect(rect.width / rect.height).toBeCloseTo(ratio, 9);
}

const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

describe('aspectRatio', () => {
  it('maps locks to width / height', () => {
    expect(aspectRatio('16:9')).toBeCloseTo(16 / 9);
    expect(aspectRatio('9:16')).toBeCloseTo(9 / 16);
    expect(aspectRatio('1:1')).toBe(1);
    expect(aspectRatio('4:3')).toBeCloseTo(4 / 3);
    expect(aspectRatio('free')).toBeNull();
  });
});

describe('createFromDrag', () => {
  it('spans from the start point to the pointer, in any direction', () => {
    expectRect(createFromDrag({ x: 100, y: 100 }, { x: 500, y: 400 }, 'free', c), {
      x: 100,
      y: 100,
      width: 400,
      height: 300,
    });
    expectRect(createFromDrag({ x: 500, y: 400 }, { x: 100, y: 100 }, 'free', c), {
      x: 100,
      y: 100,
      width: 400,
      height: 300,
    });
    expectRect(createFromDrag({ x: 500, y: 100 }, { x: 100, y: 400 }, 'free', c), {
      x: 100,
      y: 100,
      width: 400,
      height: 300,
    });
  });

  it('stops at the display edges and snaps to edges within 8 DIP', () => {
    expectRect(createFromDrag({ x: 100, y: 100 }, { x: 5000, y: -300 }, 'free', c), {
      x: 100,
      y: 0,
      width: W - 100,
      height: 100,
    });
    // Start 6 DIP from the top-left corner, end 7 DIP from the bottom-right corner.
    expectRect(createFromDrag({ x: 6, y: 6 }, { x: W - 7, y: H - 7 }, 'free', c), {
      x: 0,
      y: 0,
      width: W,
      height: H,
    });
    // 9 DIP away does not snap.
    expectRect(createFromDrag({ x: 9, y: 9 }, { x: 300, y: 300 }, 'free', c), {
      x: 9,
      y: 9,
      width: 291,
      height: 291,
    });
  });

  it('enforces the minimum size and keeps it inside the display at an edge', () => {
    expectRect(createFromDrag({ x: 200, y: 200 }, { x: 203, y: 201 }, 'free', c), {
      x: 200,
      y: 200,
      width: 40,
      height: 40,
    });
    const atCorner = createFromDrag({ x: W, y: H }, { x: W + 10, y: H + 10 }, 'free', c);
    expectRect(atCorner, { x: W - 40, y: H - 40, width: 40, height: 40 });
  });

  it('keeps the aspect lock, following the pointer along the diagonal', () => {
    expectRect(createFromDrag({ x: 0, y: 0 }, { x: 1600, y: 900 }, '16:9', c), {
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
    });
    const horizontal = createFromDrag({ x: 100, y: 100 }, { x: 900, y: 100 }, '1:1', c);
    expectRect(horizontal, { x: 100, y: 100, width: 400, height: 400 });

    const upLeft = createFromDrag({ x: 1000, y: 800 }, { x: 600, y: 500 }, '4:3', c);
    expectRatio(upLeft, '4:3');
    expect(upLeft.x + upLeft.width).toBeCloseTo(1000);
    expect(upLeft.y + upLeft.height).toBeCloseTo(800);
  });

  it('limits a locked selection by the tighter display edge', () => {
    const rect = createFromDrag({ x: 1000, y: 600 }, { x: 3000, y: 3000 }, '16:9', c);
    expectRatio(rect, '16:9');
    expectInside(rect);
    // Height-limited: 480 DIP left below the start point.
    expectRect(rect, { x: 1000, y: 600, width: 480 * (16 / 9), height: 480 });
  });
});

describe('resizeRect, free', () => {
  const start: Rect = { x: 400, y: 300, width: 800, height: 400 };

  it('moves only the dragged corner', () => {
    expectRect(resizeRect(start, 'se', { x: 50, y: 30 }, 'free', c), {
      x: 400,
      y: 300,
      width: 850,
      height: 430,
    });
    expectRect(resizeRect(start, 'nw', { x: -100, y: 20 }, 'free', c), {
      x: 300,
      y: 320,
      width: 900,
      height: 380,
    });
    expectRect(resizeRect(start, 'ne', { x: -100, y: -100 }, 'free', c), {
      x: 400,
      y: 200,
      width: 700,
      height: 500,
    });
    expectRect(resizeRect(start, 'sw', { x: 100, y: 100 }, 'free', c), {
      x: 500,
      y: 300,
      width: 700,
      height: 500,
    });
  });

  it('moves only the dragged edge', () => {
    expectRect(resizeRect(start, 'e', { x: 100, y: 999 }, 'free', c), { ...start, width: 900 });
    expectRect(resizeRect(start, 'w', { x: -50, y: 999 }, 'free', c), { ...start, x: 350, width: 850 });
    expectRect(resizeRect(start, 'n', { x: 999, y: -100 }, 'free', c), { ...start, y: 200, height: 500 });
    expectRect(resizeRect(start, 's', { x: 999, y: 60 }, 'free', c), { ...start, height: 460 });
  });

  it('flips when dragged past the opposite edge and never goes below the minimum', () => {
    expectRect(resizeRect(start, 'e', { x: -1000, y: 0 }, 'free', c), { ...start, x: 200, width: 200 });
    expectRect(resizeRect(start, 'e', { x: -790, y: 0 }, 'free', c), { ...start, width: 40 });
    expectRect(resizeRect(start, 'se', { x: -1000, y: -500 }, 'free', c), {
      x: 200,
      y: 200,
      width: 200,
      height: 100,
    });
  });

  it('snaps the moving edge to the display edge within 8 DIP and clamps beyond it', () => {
    expectRect(resizeRect(start, 'e', { x: W - 1200 - 6, y: 0 }, 'free', c), { ...start, width: W - 400 });
    expectRect(resizeRect(start, 'n', { x: 0, y: -295 }, 'free', c), { ...start, y: 0, height: 700 });
    expectRect(resizeRect(start, 'se', { x: 5000, y: 5000 }, 'free', c), {
      x: 400,
      y: 300,
      width: W - 400,
      height: H - 300,
    });
  });
});

describe('resizeRect, aspect locked', () => {
  const start: Rect = { x: 400, y: 200, width: 640, height: 360 };

  it('keeps the opposite corner fixed and the ratio from a corner', () => {
    const grown = resizeRect(start, 'se', { x: 160, y: 90 }, '16:9', c);
    expectRect(grown, { x: 400, y: 200, width: 800, height: 450 });

    const fromNw = resizeRect(start, 'nw', { x: -160, y: -90 }, '16:9', c);
    expectRect(fromNw, { x: 240, y: 110, width: 800, height: 450 });

    const fromNe = resizeRect(start, 'ne', { x: 100, y: -300 }, '16:9', c);
    expectRatio(fromNe, '16:9');
    expect(fromNe.x).toBeCloseTo(400);
    expect(fromNe.y + fromNe.height).toBeCloseTo(560);
  });

  it('shrinks when the corner moves inward along one axis only', () => {
    const shrunk = resizeRect(start, 'se', { x: -200, y: 0 }, '16:9', c);
    expect(shrunk.width).toBeLessThan(start.width);
    expectRatio(shrunk, '16:9');
    expect(shrunk.x).toBeCloseTo(400);
    expect(shrunk.y).toBeCloseTo(200);
  });

  it('adjusts the other dimension symmetrically around the center from an edge', () => {
    const wider = resizeRect(start, 'e', { x: 160, y: 0 }, '16:9', c);
    expectRect(wider, { x: 400, y: 155, width: 800, height: 450 });
    expect(center(wider).y).toBeCloseTo(center(start).y);

    const taller = resizeRect(start, 'n', { x: 0, y: -90 }, '16:9', c);
    expectRect(taller, { x: 320, y: 110, width: 800, height: 450 });
    expect(center(taller).x).toBeCloseTo(center(start).x);
  });

  it('shifts instead of leaving the display, and caps at the full display height', () => {
    const nearTop: Rect = { x: 100, y: 10, width: 640, height: 360 };
    const grown = resizeRect(nearTop, 'e', { x: 400, y: 0 }, '16:9', c);
    expectRatio(grown, '16:9');
    expectInside(grown);
    expect(grown.x).toBeCloseTo(100);
    expect(grown.y).toBeCloseTo(0);

    // Width-limited: the right display edge stops it.
    const toEdge = resizeRect(nearTop, 'e', { x: 5000, y: 0 }, '16:9', c);
    expectRect(toEdge, { x: 100, y: 0, width: W - 100, height: (W - 100) / (16 / 9) });

    // Height-limited: a 4:3 selection can be at most 1440 × 1080 on a 1920 × 1080 display.
    const capped = resizeRect({ x: 0, y: 10, width: 480, height: 360 }, 'e', { x: 5000, y: 0 }, '4:3', c);
    expectRect(capped, { x: 0, y: 0, width: H * (4 / 3), height: H });
  });

  it('keeps every handle, lock and drag inside the display, at least minimum size and on ratio', () => {
    const starts: Rect[] = [
      { x: 400, y: 200, width: 640, height: 360 },
      { x: 0, y: 0, width: 300, height: 300 },
      { x: W - 200, y: H - 150, width: 200, height: 150 },
    ];
    const deltas = [-3000, -700, -50, 0, 37, 400, 3000];
    for (const rect of starts) {
      for (const lock of ASPECT_LOCKS) {
        const fitted = refitAspect(rect, lock, c);
        for (const handle of RESIZE_HANDLES) {
          for (const dx of deltas) {
            for (const dy of deltas) {
              const out = resizeRect(fitted, handle, { x: dx, y: dy }, lock, c);
              const label = `${lock} ${handle} ${dx},${dy}`;
              expectInside(out);
              expect(out.width, label).toBeGreaterThanOrEqual(c.minSize - 1e-9);
              expect(out.height, label).toBeGreaterThanOrEqual(c.minSize - 1e-9);
              expectRatio(out, lock);
            }
          }
        }
      }
    }
  });
});

describe('moveRect and nudgeRect', () => {
  const start: Rect = { x: 400, y: 300, width: 800, height: 400 };

  it('moves by the pointer delta and stays inside the display', () => {
    expectRect(moveRect(start, { x: 100, y: -50 }, c), { ...start, x: 500, y: 250 });
    expectRect(moveRect(start, { x: 5000, y: -5000 }, c), { ...start, x: W - 800, y: 0 });
  });

  it('snaps edges to the display edges within 8 DIP', () => {
    expectRect(moveRect(start, { x: -393, y: 0 }, c), { ...start, x: 0 });
    expectRect(moveRect(start, { x: W - 1200 - 7, y: H - 700 - 8 }, c), {
      ...start,
      x: W - 800,
      y: H - 400,
    });
    expectRect(moveRect(start, { x: -391, y: 0 }, c), { ...start, x: 9 });
  });

  it('nudges exactly without snapping, clamped to the display', () => {
    const near: Rect = { ...start, x: 5 };
    expectRect(nudgeRect(near, 1, 0, c.bounds), { ...near, x: 6 });
    expectRect(nudgeRect(near, -10, 0, c.bounds), { ...near, x: 0 });
  });
});

describe('refitAspect', () => {
  it('keeps the center and the area', () => {
    const rect: Rect = { x: 400, y: 200, width: 800, height: 450 };
    const square = refitAspect(rect, '1:1', c);
    expectRatio(square, '1:1');
    expect(square.width * square.height).toBeCloseTo(800 * 450);
    expect(center(square).x).toBeCloseTo(center(rect).x);
    expect(center(square).y).toBeCloseTo(center(rect).y);
  });

  it('fits inside the display, shifting when the centered rect would leave it', () => {
    const wide: Rect = { x: 0, y: 0, width: W, height: 600 };
    const portrait = refitAspect(wide, '9:16', c);
    expectRatio(portrait, '9:16');
    expectInside(portrait);
    expect(portrait.height).toBeCloseTo(H);
    expect(center(portrait).x).toBeCloseTo(W / 2);
  });

  it('leaves the selection unchanged for free', () => {
    const rect: Rect = { x: 10, y: 20, width: 333, height: 111 };
    expect(refitAspect(rect, 'free', c)).toEqual(rect);
  });
});

describe('clampRect', () => {
  it('shrinks oversize rects and shifts them inside', () => {
    expect(clampRect({ x: -50, y: 900, width: 3000, height: 400 }, c.bounds)).toEqual({
      x: 0,
      y: 680,
      width: W,
      height: 400,
    });
  });
});

describe('snapToPixelGrid', () => {
  const bounds = { width: 1706.6666666666667, height: 960 }; // 2560×1440 at 150%

  it('rounds to whole physical pixels and maps back to DIP exactly', () => {
    const { physical, dip } = snapToPixelGrid({ x: 100.2, y: 50.5, width: 640.3, height: 360.1 }, 1.5, 'free', bounds);
    expect(physical).toEqual({ x: 150, y: 76, width: 960, height: 540 });
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(dip[key] * 1.5 - physical[key])).toBeLessThan(1e-9);
    }
  });

  it('derives the height from the rounded width under an aspect lock', () => {
    const { physical } = snapToPixelGrid({ x: 0, y: 0, width: 1280.2, height: 720.3 }, 1.5, '16:9', bounds);
    expect(physical.width).toBe(1920);
    expect(physical.height).toBe(1080);
  });

  it('never exceeds the display', () => {
    const { physical } = snapToPixelGrid({ x: 0, y: 0, width: bounds.width, height: bounds.height }, 1.5, 'free', bounds);
    expect(physical).toEqual({ x: 0, y: 0, width: 2560, height: 1440 });
  });

  it('caps at the exact physical display size when the window size in DIP was rounded up', () => {
    // The overlay window is 1707 DIP wide (2560.5 px) on a 2560 px monitor.
    const rounded = { width: 1707, height: 960 };
    const full = { x: 0, y: 0, ...rounded };
    expect(snapToPixelGrid(full, 1.5, 'free', rounded).physical.width).toBe(2561);
    expect(snapToPixelGrid(full, 1.5, 'free', rounded, { width: 2560, height: 1440 }).physical).toEqual({
      x: 0,
      y: 0,
      width: 2560,
      height: 1440,
    });
  });
});

describe('floating placement', () => {
  const toolbar = { width: 400, height: 44 };
  const chip = { width: 90, height: 24 };

  it('places the toolbar centered below, then above, then inside', () => {
    expect(placeToolbar({ x: 400, y: 200, width: 800, height: 400 }, toolbar, c.bounds, 12, 12)).toEqual({
      x: 600,
      y: 612,
      side: 'below',
    });
    expect(placeToolbar({ x: 400, y: 600, width: 800, height: 450 }, toolbar, c.bounds, 12, 12)).toEqual({
      x: 600,
      y: 544,
      side: 'above',
    });
    expect(placeToolbar({ x: 0, y: 0, width: W, height: H }, toolbar, c.bounds, 12, 12)).toEqual({
      x: 760,
      y: H - 12 - 44,
      side: 'inside',
    });
  });

  it('keeps the toolbar on screen horizontally', () => {
    const placed = placeToolbar({ x: 0, y: 100, width: 100, height: 100 }, toolbar, c.bounds, 12, 12);
    expect(placed.x).toBe(12);
  });

  it('places the size chip above the top-left corner, or inside when there is no room', () => {
    expect(placeSizeChip({ x: 400, y: 200, width: 800, height: 400 }, chip, c.bounds, 8, 8)).toEqual({
      x: 400,
      y: 168,
      side: 'above',
    });
    expect(placeSizeChip({ x: 0, y: 10, width: 800, height: 400 }, chip, c.bounds, 8, 8)).toEqual({
      x: 8,
      y: 18,
      side: 'inside',
    });
  });
});
