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

describe('custom cursor hotspot across source, viewport and texture space (#25)', () => {
  it('pins the chosen texel under size, tilt, crop, velocity, pressure, retime and random seek order', () => {
    assertProperty(fc.property(fc.record({
      skin: fc.constantFrom('dart', 'system', 'ring', 'dot', 'windows', 'macos'),
      mode: fc.constantFrom('content', 'whole'),
      aspect: fc.constantFrom('16:9', '9:16', '1:1', 'original'),
      zoom: fc.constantFrom(1.1, 1.5, 3.6, 8), speed: fc.constantFrom(0.5, 1, 2, 4),
      hx: fc.integer({ min: -16, max: 16 }), hy: fc.integer({ min: -16, max: 16 }),
      strength: fc.constantFrom(0, .15, .3), angle: fc.constantFrom(0, 12.5, 30),
      smoothing: fc.constantFrom(0, 60, 100), size: fc.constantFrom(0.5, 1.5, 3.437, 4),
      edge: fc.constantFrom(0, 1, 2, 3, 4), alpha: fc.constantFrom('#FFFF55AA', '#E7DD11'),
    }), (c) => {
      const p = createDefaultProject({ duration: 3, sourceFrame: { width: 1920, height: 1080 },
        media: { screen: 'media/screen.mp4' }, inputLogRef: 'events.jsonl' });
      const insets = { left: .125, top: .1, right: .125, bottom: .1 };
      const [l,r,top,b] = [insets.left, 1-insets.right, insets.top, 1-insets.bottom];
      const point = [{ x: l, y: top }, { x: r-1/1920, y: top }, { x: l, y: b-1/1080 },
        { x: r-1/1920, y: b-1/1080 }, { x: .56, y: .51 }][c.edge]!;
      const click = { type: 'down', button: 'left', ...point, t: 1.05, outside: false } as const;
      p.crop = insets;
      p.style.aspect = c.aspect;
      p.style.zoomMode = c.mode;
      p.style.cursor = { ...p.style.cursor, style: c.skin, smoothing: c.smoothing, tilt: { enabled: true, maxDeg: c.angle },
        press: c.strength, size: c.size, fill: c.alpha, hotspot: { x: c.hx/2, y: c.hy/2 } };
      p.zoomSegments = [{ id: 'zoom', start: .1, end: 2, scale: c.zoom, focusMode: 'fixed',
        focus: { x: .5, y: .5 }, easing: 'linear', enter: .25, exit: .25, origin: 'manual' }];
      p.cutRanges = [{ id: 'cut', start: .01, end: .125 }];
      p.speedRanges = [{ id: 'speed', start: .5, end: 1.6, speed: c.speed }];
      const scene = buildProjectScene(p, [
        { type: 'move', x: .5, y: .5, t: .93, outside: false },
        { type: 'down', button: 'right', x: .5, y: .5, t: .945, outside: false },
        click,
        { ...click, type: 'up', t: 1.3 },
        { ...click, type: 'up', t: 1.31, button: 'right' },
        { type: 'move', x: 1, y: 1, t: 1.5, outside: true },
      ]);
      const source = scene.time.toSource(scene.time.toOutput(click.t)!);
      const frame = scene.frameAt(source, 720, 'export');
      const drawn = frame.pointer?.cursor;
      expect(drawn).toBeDefined();
      const g = computeFrameGeometry(frame.layout, frame.viewport, frame.style.zoomMode);
      const at = g.sourceToOutput;
      const inverse = g.outputToSource;
      const actual = { x: drawn!.position.x * at.sx + at.ox, y: drawn!.position.y * at.sy + at.oy };
      const expected = sourceToCanvas(captureToSource(point, p.crop), frame.viewport, frame.layout, frame.style.zoomMode);
      const error = Math.hypot((actual.x-expected.x)*inverse.sx*frame.layout.sourceSize.width,
        (actual.y-expected.y)*inverse.sy*frame.layout.sourceSize.height);
      expect(error).toBeLessThanOrEqual(1);
      expect(drawn!.appearance.hotspot).toEqual(p.style.cursor.hotspot);
      expect(drawn!.size).toBeCloseTo(c.size * (1-c.strength), 9);
      expect(scene.frameAt(1.5, 720, 'export').pointer?.cursor).toBeNull();
      expect(scene.frameAt(source, 720, 'export').pointer?.cursor).toEqual(drawn); // after an out-of-order seek
    }));
  });
});
