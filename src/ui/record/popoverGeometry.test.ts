import { describe, expect, it } from 'vitest';
import { fc } from '../../shared/testing/pbt';
import { placeRecorderPopover } from './popoverGeometry';
import { recordingOverlayBounds } from '../../main/recording/overlayGeometry';

describe('Recorder floating surfaces stay in the window/work area', () => {
  const viewport = { width: 960, height: 600 };
  const bar = { left: 60, top: 9, width: 814, height: 92 };
  const anchor = { left: 83, top: 15, width: 100, height: 40 };

  it('flips below at the top and above at the bottom without anchoring inside the dock', () => {
    expect(placeRecorderPopover(viewport, anchor, bar, 304, 258)).toMatchObject({ side: 'below', top: 109, left: 8 });
    expect(placeRecorderPopover(viewport, { ...anchor, top: 514 }, { ...bar, top: 500 }, 304, 258))
      .toMatchObject({ side: 'above', top: 234, left: 8 });
  });

  it('caps available height/width and never extends outside a supported viewport', () => {
    fc.assert(fc.property(fc.integer({ min: 320, max: 1700 }), fc.integer({ min: 220, max: 1000 }),
      fc.integer({ min: -250, max: 1750 }), fc.integer({ min: -180, max: 1070 }),
      fc.integer({ min: 200, max: 800 }), fc.integer({ min: 30, max: 1000 }),
      (width, height, x, y, naturalWidth, naturalHeight) => {
        const placed = placeRecorderPopover({ width, height }, { left: x, top: y, width: 75, height: 43 },
          { ...bar, top: y }, naturalWidth, naturalHeight);
        expect(placed.left).toBeGreaterThanOrEqual(8);
        expect(placed.top).toBeGreaterThanOrEqual(8);
        expect(placed.left + placed.width).toBeLessThanOrEqual(width - 8);
        expect(placed.top + Math.min(placed.maxHeight, naturalHeight)).toBeLessThanOrEqual(height - 8);
      }));
  });

  it('bounds an inactive native overlay on negative and undersized secondary displays', () => {
    expect(recordingOverlayBounds({ x: -1920, y: -480, width: 1280, height: 720 }))
      .toEqual({ x: -1578, y: -462, width: 596, height: 78 });
    expect(recordingOverlayBounds({ x: -500, y: 35, width: 420, height: 68 }))
      .toEqual({ x: -500, y: 35, width: 420, height: 68 });
  });
});
