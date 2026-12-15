import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import {
  captureToSource,
  createCaptureOriginTracker,
  croppedSize,
  desktopToCapture,
  desktopToSource,
  pixelsToSource,
  sourceToCapture,
  sourceToPixels,
  type Crop,
  type LocatedPoint,
  type Point,
  type Rect,
} from './coords';

const NO_CROP: Crop = { top: 0, bottom: 0, left: 0, right: 0 };
const DIGITS = 9;

function expectLocated(actual: LocatedPoint, x: number, y: number, outside: boolean): void {
  expect(actual.x).toBeCloseTo(x, DIGITS);
  expect(actual.y).toBeCloseTo(y, DIGITS);
  expect(actual.outside).toBe(outside);
}

function expectPoint(actual: Point, x: number, y: number): void {
  expect(actual.x).toBeCloseTo(x, DIGITS);
  expect(actual.y).toBeCloseTo(y, DIGITS);
}

describe('desktopToCapture', () => {
  // Physical monitor size for each Windows display scale (Requirement 1.5: 100% to 300%).
  const dpiCases = [
    { scale: 1, width: 1920, height: 1080 },
    { scale: 1.25, width: 2560, height: 1440 },
    { scale: 1.5, width: 1920, height: 1080 },
    { scale: 2, width: 3840, height: 2160 },
    { scale: 3, width: 3840, height: 2160 },
  ];

  describe.each(dpiCases)('at $scale× display scale ($width×$height physical)', ({ scale, width, height }) => {
    const monitor: Rect = { x: 0, y: 0, width, height };
    const logical = { x: 400, y: 300 };
    const physical = { x: logical.x * scale, y: logical.y * scale };

    it('maps a logical hook position onto the physical pixel under the cursor', () => {
      const source = desktopToSource(logical, monitor, scale, NO_CROP);
      expectLocated(source, physical.x / width, physical.y / height, false);
      expectPoint(sourceToPixels(source, monitor, NO_CROP), physical.x, physical.y);
    });

    it('gives the same result for a physical hook position with dpiScale 1', () => {
      const fromLogical = desktopToCapture(logical, monitor, scale);
      const fromPhysical = desktopToCapture(physical, monitor, 1);
      expectLocated(fromPhysical, fromLogical.x, fromLogical.y, false);
    });

    it('keeps the last logical pixel inside and the logical far edge outside', () => {
      const edge = { x: width / scale, y: height / scale };
      expect(desktopToCapture({ x: edge.x - 1, y: edge.y - 1 }, monitor, scale).outside).toBe(false);
      expectLocated(desktopToCapture(edge, monitor, scale), 1, 1, true);
    });
  });

  it('handles a monitor left of and above the primary monitor (negative origin)', () => {
    const monitor: Rect = { x: -2560, y: -1440, width: 2560, height: 1440 };
    expectLocated(desktopToCapture({ x: -2560, y: -1440 }, monitor, 1), 0, 0, false);
    expectLocated(desktopToCapture({ x: -1280, y: -720 }, monitor, 1), 0.5, 0.5, false);
    expectLocated(desktopToCapture({ x: -1, y: -1 }, monitor, 1), 2559 / 2560, 1439 / 1440, false);
    // The primary monitor's origin is just past this monitor's bottom-right corner.
    expectLocated(desktopToCapture({ x: 0, y: 0 }, monitor, 1), 1, 1, true);
  });

  it('handles a secondary monitor right of the primary monitor', () => {
    const monitor: Rect = { x: 1920, y: -200, width: 2880, height: 1620 };
    expectLocated(desktopToCapture({ x: 1920 + 1440, y: -200 + 810 }, monitor, 1), 0.5, 0.5, false);
    expectLocated(desktopToCapture({ x: 1919, y: 0 }, monitor, 1), -1 / 2880, 200 / 1620, true);
  });

  describe('outside flag', () => {
    const rect: Rect = { x: 100, y: 50, width: 200, height: 100 };

    it('is false on the top-left pixel and the bottom-right pixel', () => {
      expectLocated(desktopToCapture({ x: 100, y: 50 }, rect, 1), 0, 0, false);
      expectLocated(desktopToCapture({ x: 299, y: 149 }, rect, 1), 199 / 200, 99 / 100, false);
    });

    it('is true past each edge, with exactly 1.0 counting as outside', () => {
      expectLocated(desktopToCapture({ x: 99, y: 100 }, rect, 1), -0.005, 0.5, true); // left
      expectLocated(desktopToCapture({ x: 300, y: 100 }, rect, 1), 1, 0.5, true); // right
      expectLocated(desktopToCapture({ x: 200, y: 49 }, rect, 1), 0.5, -0.01, true); // top
      expectLocated(desktopToCapture({ x: 200, y: 150 }, rect, 1), 0.5, 1, true); // bottom
    });

    it('keeps the converted coordinates of far-away points', () => {
      expectLocated(desktopToCapture({ x: 500, y: 250 }, rect, 1), 2, 2, true);
      expectLocated(desktopToCapture({ x: -300, y: -150 }, rect, 1), -2, -2, true);
    });

    it('treats NaN input as outside', () => {
      expect(desktopToCapture({ x: Number.NaN, y: 0 }, rect, 1).outside).toBe(true);
    });
  });

  it('rejects an invalid dpiScale or capture rect', () => {
    const rect: Rect = { x: 0, y: 0, width: 100, height: 100 };
    for (const dpi of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => desktopToCapture({ x: 0, y: 0 }, rect, dpi)).toThrow(RangeError);
    }
    expect(() => desktopToCapture({ x: 0, y: 0 }, { ...rect, width: 0 }, 1)).toThrow(RangeError);
    expect(() => desktopToCapture({ x: 0, y: 0 }, { ...rect, height: -5 }, 1)).toThrow(RangeError);
  });
});

describe('captureToSource / sourceToCapture', () => {
  const crop: Crop = { left: 0.1, right: 0.2, top: 0.25, bottom: 0.25 };

  it('is the identity without crop', () => {
    expectLocated(captureToSource({ x: 0.3, y: 0.7 }, NO_CROP), 0.3, 0.7, false);
    expectLocated(sourceToCapture({ x: 0.3, y: 0.7 }, NO_CROP), 0.3, 0.7, false);
  });

  it('maps the crop rectangle onto the unit square', () => {
    expectLocated(captureToSource({ x: 0.1, y: 0.25 }, crop), 0, 0, false);
    expectLocated(captureToSource({ x: 0.45, y: 0.5 }, crop), 0.5, 0.5, false);
    expectLocated(captureToSource({ x: 0.8, y: 0.75 }, crop), 1, 1, true);
  });

  it('flags points in the cropped-away margin as outside the source frame', () => {
    // Inside the captured frame, left of the crop line at x = 0.1.
    expectLocated(captureToSource({ x: 0.05, y: 0.5 }, crop), -0.05 / 0.7, 0.5, true);
    expectLocated(captureToSource({ x: 0.5, y: 0.9 }, crop), 0.4 / 0.7, 1.3, true);
  });

  it('recomputes outside against the captured frame when mapping back', () => {
    expectLocated(sourceToCapture({ x: 0.5, y: 0.5 }, crop), 0.45, 0.5, false);
    // Outside the source frame but still inside the captured frame.
    expectLocated(sourceToCapture({ x: -0.1, y: 0.5 }, crop), 0.03, 0.5, false);
    expectLocated(sourceToCapture({ x: 1.5, y: 0.5 }, crop), 1.15, 0.5, true);
  });

  it('round-trips a point in both directions', () => {
    const s = { x: 0.123, y: 0.987 };
    const back = captureToSource(sourceToCapture(s, crop), crop);
    expectLocated(back, s.x, s.y, false);
    const c = { x: 0.6, y: 0.1 };
    const again = sourceToCapture(captureToSource(c, crop), crop);
    expectLocated(again, c.x, c.y, false);
  });

  it('rejects a crop that leaves an empty frame', () => {
    expect(() => captureToSource({ x: 0, y: 0 }, { ...NO_CROP, left: 0.5, right: 0.5 })).toThrow(RangeError);
  });

  /**
   * Light supplementary check (not design Property 18): crop transforms are inverses, and a point
   * inside the cropped frame is always inside the captured frame.
   * **Validates: Requirements 4.8**
   */
  it('property: capture <-> source round-trips for random crops', () => {
    const edge = fc.double({ min: 0, max: 0.45, noNaN: true });
    const cropArb = fc.record({ top: edge, bottom: edge, left: edge, right: edge });
    const coord = fc.double({ min: -1, max: 2, noNaN: true });
    const pointArb = fc.record({ x: coord, y: coord });
    const tolerance = 1e-9;

    assertProperty(
      fc.property(cropArb, pointArb, (c, p) => {
        const viaSource = sourceToCapture(captureToSource(p, c), c);
        const viaCapture = captureToSource(sourceToCapture(p, c), c);
        return (
          Math.abs(viaSource.x - p.x) < tolerance &&
          Math.abs(viaSource.y - p.y) < tolerance &&
          Math.abs(viaCapture.x - p.x) < tolerance &&
          Math.abs(viaCapture.y - p.y) < tolerance
        );
      }),
    );

    const inside = fc.double({ min: 0, max: 1 - 1e-9, noNaN: true });
    assertProperty(
      fc.property(cropArb, fc.record({ x: inside, y: inside }), (c, s) => !sourceToCapture(s, c).outside),
    );
  });
});

describe('desktopToSource with crop', () => {
  it('lands on the physical pixel in the cropped Source_Frame at 150% scale', () => {
    const monitor: Rect = { x: 0, y: 0, width: 2880, height: 1620 };
    const crop: Crop = { ...NO_CROP, left: 0.1, top: 0.2 };
    // Logical (400, 300) is physical (600, 450); the crop removes 288 px on the left, 324 px on top.
    const source = desktopToSource({ x: 400, y: 300 }, monitor, 1.5, crop);
    expect(source.outside).toBe(false);
    expectPoint(sourceToPixels(source, monitor, crop), 600 - 288, 450 - 324);
  });

  it('equals desktopToCapture followed by captureToSource', () => {
    const rect: Rect = { x: -100, y: 40, width: 1000, height: 500 };
    const crop: Crop = { left: 0.05, right: 0.15, top: 0.1, bottom: 0.3 };
    const pos = { x: 321, y: 123 };
    expect(desktopToSource(pos, rect, 1.25, crop)).toEqual(captureToSource(desktopToCapture(pos, rect, 1.25), crop));
  });
});

describe('source pixel conversions', () => {
  const frame = { width: 2560, height: 1440 };
  const crop: Crop = { left: 0.1, right: 0.1, top: 0.25, bottom: 0.25 };

  it('computes the cropped Source_Frame size', () => {
    const size = croppedSize(frame, crop);
    expect(size.width).toBeCloseTo(2048, DIGITS);
    expect(size.height).toBeCloseTo(720, DIGITS);
    expect(croppedSize(frame, NO_CROP)).toEqual(frame);
  });

  it('round-trips between normalized source and pixels', () => {
    expectPoint(sourceToPixels({ x: 0.5, y: 0.25 }, frame, crop), 1024, 180);
    expectLocated(pixelsToSource({ x: 1024, y: 180 }, frame, crop), 0.5, 0.25, false);
  });

  it('flags pixels outside the cropped frame', () => {
    expectLocated(pixelsToSource({ x: 2047, y: 719 }, frame, crop), 2047 / 2048, 719 / 720, false);
    expectLocated(pixelsToSource({ x: 2048, y: 0 }, frame, crop), 1, 0, true);
    expectLocated(pixelsToSource({ x: -1, y: 0 }, frame, crop), -1 / 2048, 0, true);
  });
});

describe('createCaptureOriginTracker', () => {
  const initial: Rect = { x: 0, y: 0, width: 800, height: 600 };

  it('returns the initial rect before any update', () => {
    const tracker = createCaptureOriginTracker(initial);
    expect(tracker.rectAt(0)).toEqual(initial);
    expect(tracker.rectAt(100)).toEqual(initial);
  });

  it('returns the most recent rect at or before t', () => {
    const tracker = createCaptureOriginTracker(initial);
    expect(tracker.update({ t: 1, x: 1000, y: 200, w: 800, h: 600 })).toBe(true);
    expect(tracker.update({ t: 2, x: 1000, y: 200, w: 1600, h: 1200 })).toBe(true);
    expect(tracker.rectAt(0.999)).toEqual(initial);
    expect(tracker.rectAt(1)).toEqual({ x: 1000, y: 200, width: 800, height: 600 });
    expect(tracker.rectAt(1.5)).toEqual({ x: 1000, y: 200, width: 800, height: 600 });
    expect(tracker.rectAt(2)).toEqual({ x: 1000, y: 200, width: 1600, height: 1200 });
    expect(tracker.rectAt(60)).toEqual({ x: 1000, y: 200, width: 1600, height: 1200 });
  });

  it('keeps the cursor aligned to window content when the window moves', () => {
    const tracker = createCaptureOriginTracker(initial);
    expectLocated(tracker.toCapture({ x: 400, y: 300 }, 0.5, 1), 0.5, 0.5, false);
    tracker.update({ t: 1, x: 1000, y: 200, w: 800, h: 600 });
    // Same spot in the moved window.
    expectLocated(tracker.toCapture({ x: 1400, y: 500 }, 1.2, 1), 0.5, 0.5, false);
    // The old desktop position is now left of and above the window.
    expectLocated(tracker.toCapture({ x: 400, y: 300 }, 1.2, 1), -0.75, 1 / 6, true);
    // Events before the move still use the old position.
    expectLocated(tracker.toCapture({ x: 400, y: 300 }, 0.9, 1), 0.5, 0.5, false);
  });

  it('normalizes against the current size after a resize', () => {
    const tracker = createCaptureOriginTracker(initial);
    tracker.update({ t: 2, x: 1000, y: 200, w: 1600, h: 1200 });
    expectLocated(tracker.toCapture({ x: 1800, y: 800 }, 3, 1), 0.5, 0.5, false);
    expectLocated(tracker.toCapture({ x: 2600, y: 800 }, 3, 1), 1, 0.5, true);
  });

  it('applies the hook dpiScale on top of the tracked physical rect', () => {
    const tracker = createCaptureOriginTracker({ x: 300, y: 150, width: 1200, height: 900 });
    // Logical (600, 400) at 150% is physical (900, 600).
    expectLocated(tracker.toCapture({ x: 600, y: 400 }, 0, 1.5), 0.5, 0.5, false);
  });

  it('inserts out-of-order updates by time and lets the last of equal times win', () => {
    const tracker = createCaptureOriginTracker(initial);
    tracker.update({ t: 3, x: 30, y: 0, w: 800, h: 600 });
    tracker.update({ t: 1, x: 10, y: 0, w: 800, h: 600 });
    tracker.update({ t: 2, x: 20, y: 0, w: 800, h: 600 });
    tracker.update({ t: 2, x: 21, y: 0, w: 800, h: 600 });
    expect([0.5, 1, 2, 2.5, 3, 4].map((t) => tracker.rectAt(t).x)).toEqual([0, 10, 21, 21, 30, 30]);
  });

  it('ignores unusable rects and keeps the previous one', () => {
    const tracker = createCaptureOriginTracker(initial);
    tracker.update({ t: 1, x: 50, y: 50, w: 800, h: 600 });
    expect(tracker.update({ t: 2, x: 0, y: 0, w: 0, h: 600 })).toBe(false);
    expect(tracker.update({ t: 3, x: Number.NaN, y: 0, w: 800, h: 600 })).toBe(false);
    expect(tracker.update({ t: Number.NaN, x: 0, y: 0, w: 800, h: 600 })).toBe(false);
    expect(tracker.rectAt(5)).toEqual({ x: 50, y: 50, width: 800, height: 600 });
  });

  it('does not share state with the caller', () => {
    const rect = { ...initial };
    const tracker = createCaptureOriginTracker(rect);
    rect.x = 999;
    expect(tracker.rectAt(0).x).toBe(0);
    expect(Object.isFrozen(tracker.rectAt(0))).toBe(true);
  });

  it('rejects an invalid initial rect', () => {
    expect(() => createCaptureOriginTracker({ ...initial, width: 0 })).toThrow(RangeError);
  });
});
