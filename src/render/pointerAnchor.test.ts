import { describe, expect, it } from 'vitest';
import { assertProperty, fc } from '../shared/testing/pbt';
import { captureToSource } from '../domain/coords';
import { sourceToCanvas } from '../domain/layout';
import { createDefaultProject } from '../domain/model';
import { computeFrameGeometry } from './math/geometry';
import { buildProjectScene } from './projectScene';

describe('click overlay anchoring', () => {
  it('Property 16: click uses the same Source_Frame to Canvas transform as the screen', () => {
    assertProperty(fc.property(
      fc.constantFrom('whole', 'content'),
      fc.constantFrom('16:9', '9:16', '4:3', '1:1', 'original'),
      fc.integer({ min: 11, max: 50 }), fc.integer({ min: 100, max: 899 }), fc.integer({ min: 50, max: 949 }),
      (mode, aspect, zoom, x, y) => {
        const p = createDefaultProject({ duration: 3, sourceFrame: { width: 1920, height: 1080 },
          media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl' });
        p.crop = { top: 0, left: 0.1, right: 0.1, bottom: 0 };
        p.style.zoomMode = mode;
        p.style.aspect = aspect;
        p.zoomSegments = [{ id: 'z', start: 0, end: 3, scale: zoom / 10,
          focusMode: 'fixed', focus: { x: 0.3, y: 0.5 }, easing: 'linear', enter: 0.2, exit: 0.2, origin: 'manual' }];
        const click = { type: 'down', button: 'left', x: x / 1000, y: y / 1000, t: 1, outside: false } as const;
        const frame = buildProjectScene(p, [click]).frameAt(1.1, 720, 'export');
        const anchor = frame.pointer?.clicks[0]?.position;
        expect(anchor).toBeDefined();
        const g = computeFrameGeometry(frame.layout, frame.viewport, mode).sourceToOutput;
        const expected = sourceToCanvas(captureToSource(click, p.crop), frame.viewport, frame.layout, mode);
        expect(anchor!.x * g.sx + g.ox).toBeCloseTo(expected.x, 9);
        expect(anchor!.y * g.sy + g.oy).toBeCloseTo(expected.y, 9);
      },
    ));
  });
});
